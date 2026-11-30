import css from './rightbar-hints.css';

const rightbar = '[data-sidebar-right-session]';
const controls = 'button, [role="button"], a, [role="tab"]';
const titled = 'button[title], [role="button"][title], a[title], [role="tab"][title]';

/** One shared hint follows the rightbar's title-based controls. */
export function mountRightbarHints() {
  const style = document.createElement('style');
  style.textContent = css;
  document.head.append(style);
  const bubble = document.createElement('span');
  bubble.className = 'bg-rightbar-hint';
  bubble.setAttribute('role', 'tooltip');
  bubble.hidden = true;
  document.body.append(bubble);
  const labels = new Map();
  const lifetime = new AbortController();
  const options = { signal: lifetime.signal };
  let current, timer;
  function position() {
    if (!current?.getClientRects().length) return dismiss();
    if (bubble.hidden) return;
    const rect = current.getBoundingClientRect();
    const width = bubble.offsetWidth;
    bubble.style.left = Math.max(8, Math.min(rect.left + (rect.width - width) / 2, window.innerWidth - width - 8)) + 'px';
    bubble.style.top = (rect.bottom + bubble.offsetHeight + 6 <= window.innerHeight ? rect.bottom + 6 : rect.top - bubble.offsetHeight - 6) + 'px';
  }
  function show(target) {
    if (current !== target) return;
    bubble.textContent = labels.get(target);
    bubble.hidden = false;
    position();
  }
  function dismiss() {
    clearTimeout(timer);
    current = undefined;
    bubble.hidden = true;
  }
  function register(target) {
    const title = target.getAttribute('title');
    if (title === null || !target.closest(rightbar)) return;
    target.removeAttribute('title');
    if (!title) {
      labels.delete(target);
      if (current === target) dismiss();
      return;
    }
    labels.set(target, title);
    if (current === target && !bubble.hidden) show(target);
  }
  function scan(node) {
    if (node.nodeType !== 1) return;
    if (node.matches(titled)) register(node);
    for (const target of node.querySelectorAll(titled)) register(target);
  }
  for (const scope of document.querySelectorAll(rightbar)) scan(scope);
  const observer = new MutationObserver(records => {
    for (const record of records) {
      if (record.type === 'attributes') {
        if (record.target.matches(controls)) register(record.target);
      } else {
        for (const node of record.addedNodes) {
          if (node.nodeType === 1 && (node.closest(rightbar) || node.querySelector(rightbar))) scan(node);
        }
        if (record.removedNodes.length) {
          for (const target of labels.keys()) if (!target.isConnected) labels.delete(target);
        }
      }
    }
    if (current && !current.getClientRects().length) dismiss();
  });
  observer.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['title', 'hidden'] });
  const enter = event => {
    if (event.pointerType === 'touch') return;
    const target = event.target.closest?.(controls);
    if (!target || target === current || !labels.has(target)) return;
    const switching = !bubble.hidden;
    clearTimeout(timer);
    current = target;
    if (switching || event.type === 'focusin') show(target);
    else timer = setTimeout(() => show(target), 450);
  };
  const leave = event => {
    if (!current?.contains(event.target) || current.contains(event.relatedTarget)) return;
    clearTimeout(timer);
    timer = setTimeout(dismiss, 85);
  };
  document.addEventListener('pointerover', enter, options);
  document.addEventListener('focusin', enter, options);
  document.addEventListener('pointerout', leave, options);
  document.addEventListener('focusout', leave, options);
  document.addEventListener('click', dismiss, options);
  document.addEventListener('keydown', event => { if (event.key === 'Escape') dismiss(); }, options);
  window.addEventListener('scroll', position, { ...options, capture: true });
  window.addEventListener('resize', position, options);
  return () => {
    lifetime.abort();
    observer.disconnect();
    dismiss();
    for (const [target, title] of labels) if (!target.hasAttribute('title')) target.setAttribute('title', title);
    bubble.remove();
    style.remove();
  };
}
