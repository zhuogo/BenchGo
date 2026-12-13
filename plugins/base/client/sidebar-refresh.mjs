/** Poll native status only while visible; Workspace rows already have a Host feed. */
export function startSidebarPolling({ refresh, onError, isActive, document: page = globalThis.document, schedule = setTimeout, unschedule = clearTimeout }) {
  const paused = () => page?.hidden || page?.documentElement?.hasAttribute('data-benchgo-workbench-inactive');
  let disposed = false, controller, failures = 0, timer;
  const poll = async () => {
    unschedule(timer);
    if (disposed || controller || paused()) return;
    const request = controller = new AbortController();
    try { await refresh(request.signal); if (!request.signal.aborted) failures = 0; }
    catch (error) {
      if (!request.signal.aborted) { failures++; onError(error); }
    }
    finally {
      controller = undefined;
      if (!disposed && !paused()) {
        const delay = failures ? Math.min(30_000, 1000 * 2 ** Math.min(failures - 1, 4)) : (isActive() ? 2000 : 10000);
        timer = schedule(poll, request.signal.aborted ? 0 : delay);
      }
    }
  };
  const visibility = () => {
    if (paused()) { unschedule(timer); controller?.abort(); }
    else void poll();
  };
  page?.addEventListener('visibilitychange', visibility);
  page?.addEventListener('benchgo:workbench-visibility', visibility);
  void poll();
  return () => {
    disposed = true; unschedule(timer); controller?.abort();
    page?.removeEventListener('visibilitychange', visibility);
    page?.removeEventListener('benchgo:workbench-visibility', visibility);
  };
}
