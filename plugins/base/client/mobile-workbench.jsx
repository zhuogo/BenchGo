import React, { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { DeviceLauncher } from '../../link/client/device-launcher.jsx';
import { holdInert } from '../../shared/client/inert.mjs';
import { UIIcon } from './iconsax.jsx';
import css from './mobile-workbench.css';
import { trackFrameResize } from './resize-settling.mjs';
import { moduleSource } from './modules.mjs';
import { mobileLayoutSnapshot, subscribeMobileLayout } from './responsive-layout.mjs';

const FOCUSABLE = 'button:not(:disabled), a[href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [contenteditable="true"], [tabindex]:not([tabindex="-1"])';
const NAVIGATION = '.cmd-session, .cmd-new-chat, .cmd-recent-new-chat, .cmd-project-new, [class*="newSession"], .ba-card, .ba-assistant-resources, .ba-section-add';

/** Responsive chrome around the real web workbench; no duplicate session/config state. */
export function MobileWorkbench({ ctx }) {
  const modules = useSyncExternalStore(moduleSource.subscribe, moduleSource.getSnapshot);
  const chrome = useRef(null), opener = useRef(null);
  const mobile = useSyncExternalStore(subscribeMobileLayout, mobileLayoutSnapshot);
  const [open, setOpen] = useState(false);
  const [overlay, setOverlay] = useState(null);
  const [leading, setLeading] = useState(null);
  useEffect(() => {
    const frame = chrome.current?.closest('.cmd-shell-frame');
    if (!frame) return;
    const update = () => setLeading(frame.querySelector('[data-cmd-mobile-leading]'));
    const observer = new MutationObserver(records => {
      // Streaming tokens do not change navigation. Only inspect the frame
      // when a mounted/unmounted branch contains the header slot.
      if (records.some(record => [...record.addedNodes, ...record.removedNodes].some(node =>
        node.nodeType === 1 && (node.matches('[data-cmd-mobile-leading]') || node.querySelector('[data-cmd-mobile-leading]'))))) update();
    });
    observer.observe(frame, { subtree: true, childList: true });
    update();
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    const frame = chrome.current?.closest('.cmd-shell-frame');
    if (!frame) return;
    setOverlay(frame.querySelector('[data-shell-overlay]'));
    const update = () => setOpen(!frame.hasAttribute('data-sidebar-collapsed'));
    const observer = new MutationObserver(update);
    observer.observe(frame, { attributes: true, attributeFilter: ['data-sidebar-collapsed'] });
    update();
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    const frame = chrome.current?.closest('.cmd-shell-frame');
    return trackFrameResize(frame, window.ResizeObserver);
  }, []);
  useEffect(() => {
    if (!mobile) return;
    const viewport = window.visualViewport, root = document.documentElement;
    const previous = root.style.getPropertyValue('--cmd-mobile-viewport-height');
    let measuredHeight;
    const measure = () => {
      // Pinch zoom remains native; only keyboard/browser chrome resize the shell.
      if (!viewport || viewport.scale === 1) {
        const height = Math.round(viewport?.height ?? window.innerHeight);
        if (height !== measuredHeight) {
          measuredHeight = height;
          root.style.setProperty('--cmd-mobile-viewport-height', height + 'px');
        }
      }
    };
    measure();
    viewport?.addEventListener('resize', measure);
    window.addEventListener('resize', measure);
    return () => {
      viewport?.removeEventListener('resize', measure);
      window.removeEventListener('resize', measure);
      if (previous) root.style.setProperty('--cmd-mobile-viewport-height', previous);
      else root.style.removeProperty('--cmd-mobile-viewport-height');
    };
  }, [mobile]);
  useEffect(() => {
    if (!mobile || !open) return;
    const frame = chrome.current?.closest('.cmd-shell-frame');
    const drawer = frame?.querySelector('[data-plus-sidebar]');
    if (!frame || !drawer) return;
    const main = frame.querySelector('[data-plus-center]');
    // Keep the header navigation reachable while the drawer blocks the conversation.
    // AppFrame owns the right column's inert attribute across all overlays.
    const background = [...frame.querySelectorAll(':scope > [data-shell-bottom]')];
    const navigationBar = opener.current?.closest('.cmd-mobile-navigation');
    let branch = navigationBar;
    if (main && !main.contains(branch)) background.push(main);
    while (branch && branch !== main && main?.contains(branch)) {
      const parent = branch.parentElement;
      background.push(...[...parent.children].filter(node => node !== branch));
      branch = parent;
    }
    const releaseBackground = holdInert(background);
    const attributes = ['role', 'aria-modal', 'aria-label'].map(name => [name, drawer.getAttribute(name)]);
    const desktopToggle = document.querySelector('html[data-windows-titlebar] [data-sidebar-toggle]');
    const rail = desktopToggle ? frame.querySelector(':scope > .cmd-workbench-rail') : null;
    drawer.setAttribute('role', 'dialog');
    drawer.setAttribute('aria-modal', 'true');
    drawer.setAttribute('aria-label', '工作台导航');
    const close = () => { if (!frame.hasAttribute('data-sidebar-collapsed')) ctx.layout.toggleSidebar(); };
    const controls = () => [desktopToggle, ...(rail?.querySelectorAll(FOCUSABLE) ?? []), ...(navigationBar?.querySelectorAll(FOCUSABLE) ?? []), ...drawer.querySelectorAll(FOCUSABLE)]
      .filter(node => node && !node.closest('[inert]') && node.getClientRects().length);
    const initialControls = controls();
    (initialControls.find(node => drawer.contains(node)) ?? initialControls[0])?.focus({ preventScroll: true });
    const onKey = event => {
      // Official settings/menus own focus and Escape when portalled above us.
      if ([...document.querySelectorAll('dialog:modal, [role="dialog"][aria-modal="true"]')].some(node => node !== drawer && node.getClientRects().length)) return;
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(); }
      if (event.key !== 'Tab') return;
      event.preventDefault();
      const nodes = controls(), index = nodes.indexOf(document.activeElement), direction = event.shiftKey ? -1 : 1;
      if (index < 0) (event.shiftKey ? nodes.at(-1) : nodes[0])?.focus();
      else nodes[(index + direction + nodes.length) % nodes.length].focus();
    };
    document.addEventListener('keydown', onKey, true);
    return () => {
      const restoreFocus = drawer.contains(document.activeElement) || document.activeElement === document.body;
      document.removeEventListener('keydown', onKey, true);
      releaseBackground();
      for (const [name, value] of attributes) { if (value === null) drawer.removeAttribute(name); else drawer.setAttribute(name, value); }
      if (restoreFocus) (desktopToggle || opener.current)?.focus({ preventScroll: true });
    };
  }, [ctx, mobile, open, leading]);
  useEffect(() => {
    if (!mobile || !open) return;
    const frame = chrome.current?.closest('.cmd-shell-frame');
    const drawer = frame?.querySelector('[data-plus-sidebar]');
    if (!drawer) return;
    let closeFrame;
    const closeAfterNavigation = () => {
      if (closeFrame !== undefined) cancelAnimationFrame(closeFrame);
      // Native listeners below React's root run before delegated onClick.
      // A microtask can unmount a tapped label before React receives it.
      closeFrame = requestAnimationFrame(() => {
        closeFrame = undefined;
        if (!frame.hasAttribute('data-sidebar-collapsed')) ctx.layout.toggleSidebar();
      });
    };
    const onNavigate = event => {
      const target = event.target.closest?.('button, a');
      if (!target) return;
      if (target.matches(NAVIGATION)) closeAfterNavigation();
    };
    drawer.addEventListener('click', onNavigate);
    return () => {
      if (closeFrame !== undefined) cancelAnimationFrame(closeFrame);
      drawer.removeEventListener('click', onNavigate);
    };
  }, [ctx, mobile, open]);
  const navigation = mobile && <div className={'cmd-mobile-navigation' + (leading ? '' : ' cmd-mobile-navigation-fallback')}>
    <button ref={opener} type="button" aria-label={open ? '收起侧边栏' : '打开侧边栏'} aria-expanded={open} aria-haspopup="dialog" onClick={() => ctx.layout.toggleSidebar()}><UIIcon name="collapse" className={!open ? 'cmd-mobile-sidebar-icon-open' : ''} size={21} /></button>
    {modules.link && <div className="cmd-mobile-device"><DeviceLauncher compact /></div>}
  </div>;
  return <div ref={chrome} className="cmd-mobile-workbench" hidden={!mobile}>
    {leading ? createPortal(navigation, leading) : navigation}
    {mobile && open && overlay && createPortal(<button type="button" className="cmd-mobile-drawer-mask" aria-label="关闭侧边栏" tabIndex={-1} onClick={() => ctx.layout.toggleSidebar()} />, overlay)}
  </div>;
}

export function applyMobileWorkbench(ctx) {
  const style = document.createElement('style');
  style.dataset.commanderMobileWorkbench = '';
  style.textContent = css; document.head.append(style);
  ctx.effect(() => () => style.remove());
  ctx.slots.inject('conversation.header.leading', () => ctx.slots.register({
    name: 'conversation.header.leading', id: 'commander-mobile-navigation', priority: -10,
  }, () => <div data-cmd-mobile-leading="" />));
  ctx.slots.inject('shell.overlay', () => ctx.slots.register({
    name: 'shell.overlay', id: 'commander-mobile-workbench', order: -100, inject: () => ({ ctx }),
  }, MobileWorkbench));
}
