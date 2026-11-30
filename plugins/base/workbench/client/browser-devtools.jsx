import React, { useLayoutEffect, useRef } from 'react';

export function BrowserDevToolsDock({ invoke, close, detach, fail }) {
  const seat = useRef(null);
  useLayoutEffect(() => {
    const element = seat.current;
    let disposed = false;
    let animation;
    let previous;
    const bounds = () => {
      const { x, y, width, height } = element.getBoundingClientRect();
      if (!width || !height || !element.checkVisibility({ checkVisibilityCSS: true })
        || element.closest('[hidden], [inert], [aria-hidden="true"]')
        || document.documentElement.matches(':has([data-dockkit-pointer])')) return null;
      const hit = document.elementFromPoint(x + width / 2, y + height / 2);
      return element.contains(hit) ? { x, y, width, height } : null;
    };
    const update = () => {
      cancelAnimationFrame(animation);
      animation = requestAnimationFrame(() => {
        const rect = bounds();
        const next = JSON.stringify(rect);
        if (previous === next) return;
        previous = next;
        invoke('bounds', rect).catch(() => {});
      });
    };
    invoke('open', bounds()).catch(() => { if (!disposed) fail(); });
    const lifetime = new AbortController();
    const resize = new ResizeObserver(update);
    const mutations = new MutationObserver(update);
    resize.observe(element);
    mutations.observe(document.body, { subtree: true, childList: true, attributes: true,
      attributeFilter: ['class', 'style', 'hidden', 'inert', 'aria-hidden', 'open', 'data-dockkit-pointer'] });
    window.addEventListener('resize', update, { signal: lifetime.signal });
    window.addEventListener('scroll', update, { capture: true, signal: lifetime.signal });
    return () => {
      disposed = true;
      cancelAnimationFrame(animation);
      lifetime.abort();
      resize.disconnect();
      mutations.disconnect();
      invoke('bounds', null).catch(() => {});
    };
  }, [invoke, fail]);

  return <section className="bg-browser-devtools" aria-label="开发者工具">
    <div className="bg-browser-devtools-header">
      <button type="button" onClick={detach}>独立窗口</button>
      <button type="button" onClick={close}>关闭</button>
    </div>
    <div className="bg-browser-devtools-seat" ref={seat} />
  </section>;
}
