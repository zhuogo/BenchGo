import React, { useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import mark from '../../../assets/brand/benchgo-mark.svg';
import { WorkbenchRailTooltip } from './workbench-rail-tooltip.jsx';
import { UIIcon } from './iconsax.jsx';
import { mobileLayoutSnapshot, subscribeMobileLayout } from './responsive-layout.mjs';
import { frameRadius, railOutline, rootRadius } from './workbench-rail-geometry.mjs';

const markSrc = 'data:image/svg+xml,' + encodeURIComponent(mark);
const railPositionKey = 'benchgo.workbench.rail-position';
function readRailPosition() {
  try {
    const value = localStorage.getItem(railPositionKey);
    const top = Number(value);
    return value !== null && Number.isFinite(top) && top >= 0 ? top : null;
  } catch { return null; }
}
const settingsListeners = new Set();
let settingsSeat = null;
const subscribeSettingsSeat = listener => { settingsListeners.add(listener); return () => settingsListeners.delete(listener); };
function setSettingsSeat(node) {
  settingsSeat = node;
  for (const listener of settingsListeners) listener();
}

export function RailSettings({ children }) {
  const seat = useSyncExternalStore(subscribeSettingsSeat, () => settingsSeat);
  return seat ? createPortal(children, seat) : children;
}

export function matchesSidebarSearch(query, ...parts) {
  return !query || parts.filter(Boolean).join(' ').toLowerCase().includes(query.toLowerCase());
}

export function WorkbenchSections({ children }) {
  const ref = useRef(null);
  useLayoutEffect(() => {
    const container = ref.current;
    const update = () => {
      const sections = [...container.children].map(section => ({
        section,
        header: section.querySelector('.cmd-sidebar-section-header'),
        content: section.querySelector('.cmd-sidebar-section-content'),
        open: section.dataset.open === 'true',
      }));
      let room = Math.max(0, container.clientHeight - sections.reduce((height, { header }) => height + header.offsetHeight, 0));
      const open = sections.filter(item => item.open).map(item => ({
        ...item, height: item.content.offsetHeight,
      })).sort((a, b) => a.height - b.height);
      const heights = new Map();
      // Give short lists their natural height and share the remaining space among long lists.
      open.forEach(({ section, height }, index) => {
        const size = Math.min(height, Math.floor(room / (open.length - index)));
        heights.set(section, size);
        room -= size;
      });
      const lastOpen = sections.findLastIndex(item => item.open);
      const dock = lastOpen < 0 ? null : sections[lastOpen + 1];
      sections.forEach(item => {
        item.section.style.setProperty('--cmd-section-height', (heights.get(item.section) ?? 0) + 'px');
        item.section.style.setProperty('--cmd-section-gap', (item === dock ? room : 0) + 'px');
      });
    };
    const sizes = new ResizeObserver(update);
    const observe = () => {
      sizes.disconnect();
      sizes.observe(container);
      container.querySelectorAll('.cmd-sidebar-section-content, .cmd-sidebar-section-header').forEach(node => sizes.observe(node));
      update();
    };
    const states = new MutationObserver(records => {
      if (records.some(record => record.target === container)) observe();
      else if (records.some(record => record.target.parentElement === container)) update();
    });
    states.observe(container, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-open'] });
    observe();
    return () => { states.disconnect(); sizes.disconnect(); };
  }, []);
  return <div ref={ref} className="cmd-workbench-sections">{children}</div>;
}

export function WorkbenchRail({ panelNavigation, active, onWorkspace, onPanelNavigation, children }) {
  const anchor = useRef(null), rail = useRef(null), grip = useRef(null), outline = useRef(null);
  const position = useRef(0), drag = useRef(null);
  const [userPosition] = useState(() => ({ current: readRailPosition() }));
  const mobileViewport = useSyncExternalStore(subscribeMobileLayout, mobileLayoutSnapshot);
  const [frame, setFrame] = useState(null);
  const [desktopMode, setDesktopMode] = useState(null);
  const mobile = mobileViewport && !desktopMode && active;
  const windowed = desktopMode === 'windowed';
  const chrome = globalThis.dshDesktop?.workbenchRail;
  useLayoutEffect(() => {
    setFrame(anchor.current?.closest('.cmd-shell-frame') ?? null);
  }, []);
  useLayoutEffect(() => {
    const root = document.documentElement;
    const sync = () => {
      const windows = root.hasAttribute('data-windows-titlebar');
      const pinned = root.hasAttribute('data-fullscreen') || root.hasAttribute('data-benchgo-maximized');
      // Stock Harness has no native edge extension. Keep the rail inside its frame.
      setDesktopMode(windows ? pinned || !chrome ? 'pinned' : 'windowed' : null);
    };
    const observer = new MutationObserver(sync);
    observer.observe(root, { attributes: true, attributeFilter: ['data-windows-titlebar', 'data-fullscreen', 'data-benchgo-maximized'] });
    sync();
    return () => observer.disconnect();
  }, [chrome]);

  const limits = () => {
    const top = frame?.offsetTop || 0;
    const caption = parseFloat(getComputedStyle(frame || document.documentElement).getPropertyValue('--dsh-windows-titlebar-height')) || 0;
    const minimum = top + caption + 14;
    return [minimum, Math.max(minimum, (frame?.clientHeight || innerHeight) - (rail.current?.offsetHeight || 0) - rootRadius - frameRadius)];
  };
  const publish = () => {
    if (chrome && windowed && frame && !mobile && rail.current) {
      const { top, height } = rail.current.getBoundingClientRect();
      if (!height || getComputedStyle(rail.current).visibility !== 'visible') {
        outline.current?.removeAttribute('d');
        chrome.clear();
        return;
      }
      const gripVisible = rail.current.matches(':hover, :has(:focus-visible), [data-dragging]');
      outline.current?.setAttribute('d', railOutline(top, height, gripVisible, innerWidth, innerHeight));
      chrome.position(top, height, gripVisible);
    }
  };
  const moveTo = value => {
    const [min, max] = limits();
    position.current = Math.max(min, Math.min(max, value));
    rail.current.style.transform = 'translateY(' + position.current + 'px)';
    grip.current?.setAttribute('aria-valuenow', String(Math.round(100 * (max - position.current) / Math.max(1, max - min))));
    publish();
  };
  const rememberPosition = () => {
    userPosition.current = position.current;
    try { localStorage.setItem(railPositionKey, String(position.current)); }
    catch { /* The position still lasts for this workspace view. */ }
  };
  useLayoutEffect(() => {
    if (!frame || mobile) return;
    const node = rail.current;
    if (!windowed) { node.style.removeProperty('transform'); return; }
    const sync = () => {
      if (!node.offsetHeight) { publish(); return; }
      const [min, max] = limits();
      moveTo(userPosition.current ?? (min + max) / 2);
    };
    const observe = new ResizeObserver(sync);
    observe.observe(frame);
    observe.observe(node);
    sync();
    return () => {
      observe.disconnect();
      drag.current = null;
      delete node.dataset.dragging;
      chrome?.clear();
    };
  }, [frame, mobile, windowed, chrome]);

  const finish = event => {
    if (drag.current?.id !== event.pointerId) return;
    if (event.type === 'pointerup' && drag.current.moved) {
      moveTo(drag.current.start + event.clientY - drag.current.y);
      rememberPosition();
    }
    drag.current = null;
    delete rail.current.dataset.dragging;
    publish();
  };
  const content = <div ref={rail} className="cmd-workbench-rail" data-windowed={windowed || undefined}
    data-native-edge={!!chrome && windowed || undefined} role="group" aria-label="BenchGo 活动栏"
    onPointerEnter={publish} onPointerLeave={publish} onFocus={publish} onBlur={() => queueMicrotask(publish)}>
    {windowed && <div ref={grip} className="cmd-workbench-rail-grip" role="slider" tabIndex={0}
      aria-label="工具栏位置" aria-orientation="vertical" aria-valuemin={0} aria-valuemax={100} aria-valuenow={50}
      onPointerDown={event => {
        if (event.button !== 0 || drag.current) return;
        drag.current = { id: event.pointerId, y: event.clientY, start: position.current };
        event.currentTarget.setPointerCapture(event.pointerId);
        rail.current.dataset.dragging = '';
      }}
      onPointerMove={event => {
        const pointer = drag.current;
        if (pointer?.id === event.pointerId && (pointer.moved || event.clientY !== pointer.y)) {
          pointer.moved = true;
          moveTo(pointer.start + event.clientY - pointer.y);
        }
      }}
      onPointerUp={finish} onPointerCancel={finish} onLostPointerCapture={finish}
      onKeyDown={event => {
        const [min, max] = limits();
        const value = { ArrowUp: position.current - 12, ArrowDown: position.current + 12, Home: max, End: min }[event.key];
        if (value === undefined) return;
        event.preventDefault();
        moveTo(value);
        rememberPosition();
      }}><span aria-hidden="true" /></div>}
    <WorkbenchRailTooltip label="工作台">
      <button type="button" className="cmd-workbench-rail-button cmd-workbench-open" aria-label="工作台" aria-current={active ? 'page' : undefined} onClick={onWorkspace}>
        <img src={markSrc} alt="" />
      </button>
    </WorkbenchRailTooltip>
    <div className="cmd-workbench-tools" onClickCapture={event => {
      if (event.target.closest('button, a')) onPanelNavigation?.();
    }}>{panelNavigation}</div>
    {children}
    <div className="cmd-workbench-rail-settings" ref={setSettingsSeat} />
  </div>;

  return <><span ref={anchor} hidden />{frame && !mobile ? createPortal(<>{content}
    {chrome && windowed && <svg className="cmd-workbench-outline" aria-hidden="true">
      <path ref={outline} />
    </svg>}
  </>, frame) : content}</>;
}

export function SidebarSection({ section, label, open, onToggle, action, status, children }) {
  const bodyId = useId();
  return <section className={'cmd-sidebar-section cmd-sidebar-' + section} data-open={open} aria-label={label}>
    <header className="cmd-sidebar-section-header">
      <button type="button" className="cmd-sidebar-section-toggle" aria-expanded={open} aria-controls={bodyId} onClick={onToggle}>
        <span className="cmd-section-label">{label}{status}</span><UIIcon name="chevronDown" size={13} />
      </button>
      {action}
    </header>
    <div id={bodyId} className="cmd-sidebar-section-body" inert={!open} aria-hidden={!open || undefined}>
      <div className="cmd-sidebar-section-content">{children}</div>
    </div>
  </section>;
}
