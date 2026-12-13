import { isWorkbenchPanel, workbenchPageOpen } from './workbench-destination.mjs';

// RC1 reads the translated metadata of each declared row synchronously on the
// Host. Limit speculative reads to the two built-in desktop bundles. The Host
// owns invalidation, and the page still fetches its current inventory on demand.
export function warmDesktopExtensions(ctx, view = window) {
  const { document } = view;
  const events = ['pointerdown', 'keydown', 'wheel', 'visibilitychange'];
  let stopped = false, timer, retries = 12;
  const stop = () => {
    stopped = true;
    view.clearTimeout(timer);
    for (const event of events) document.removeEventListener(event, stop, true);
  };
  const names = ['@deepseek-ai/dsh-web-app', '@deepseek-ai/dsh-base'];
  const schedule = delay => {
    timer = view.setTimeout(async () => {
      if (stopped) return;
      let more = false;
      try {
        if (document.hidden || workbenchPageOpen() || !isWorkbenchPanel(ctx.layout.panelInfo.getSnapshot().activePanelId)) return;
        // A new desktop process can finish connecting before the editor mounts.
        if (!document.querySelector('[data-composer-input]')) {
          more = retries-- > 0;
          return;
        }
        if (!ctx.slots.entries('main').some(entry => entry.options?.key === 'plugins' && entry.locale === 'pluginManager')) return;
        const result = await ctx.remote.pluginManager.listBundles({ names: [names.shift()] });
        more = result.ok && names.length > 0;
      } catch {
        // Optional read only. Let the official page handle refresh and errors.
      } finally {
        if (more && !stopped) schedule(250);
        else stop();
      }
    }, delay);
  };
  if (!document.hidden) {
    for (const event of events) document.addEventListener(event, stop, true);
    schedule(1800);
  }
  return stop;
}
