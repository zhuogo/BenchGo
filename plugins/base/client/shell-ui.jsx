import React, { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { mountToolsPage } from './tools-page.jsx';
import { AppFrame } from '../../../deepseek-harness/packages/client/ui-layout/src/client/AppFrame.tsx';
import { createResponsiveLayoutActions, mobileLayoutSnapshot, subscribeMobileLayout } from './responsive-layout.mjs';
import { SidebarRoot } from '../../../deepseek-harness/packages/client/ui-sidebar/src/client/SidebarRoot.tsx';
import { SettingsRoot } from '../../../deepseek-harness/packages/client/ui-settings-general/src/client/SettingsRoot.tsx';
import { SETTINGS_SHELL_SLOT, findSettingsShell } from './settings-shell.mjs';
import { isWorkbenchPanel, subscribeWorkbenchPage, workbenchPageOpen } from './workbench-destination.mjs';
/** Reversible views retain the official owner's stores, injections and child-slot declarations. */
export function recentTranslation(locale,original){return function(namespace,key,params){return key==='workspace.defaultName'?(locale.getLocale().active==='zh'?'最近':'Recent'):original.call(this,namespace,key,params);};}

function ResponsiveAppFrame(props) {
  const actions = useMemo(() => createResponsiveLayoutActions(props.actions), [props.actions]);
  const mobileNavigation = useSyncExternalStore(subscribeMobileLayout, mobileLayoutSnapshot);
  const workbenchPanel = props.usePanelInfo(info => isWorkbenchPanel(info.activePanelId));
  const overlayPage = useSyncExternalStore(subscribeWorkbenchPage, workbenchPageOpen);
  const [resourceEmbedded, setResourceEmbedded] = useState(() => document.documentElement.hasAttribute('data-resource-embedded'));
  useEffect(() => {
    const root = document.documentElement;
    const sync = () => setResourceEmbedded(root.hasAttribute('data-resource-embedded'));
    const observer = new MutationObserver(sync);
    observer.observe(root, { attributes: true, attributeFilter: ['data-resource-embedded'] });
    sync();
    return () => observer.disconnect();
  }, []);
  useEffect(() => () => actions.dispose(), [actions]);
  return <AppFrame {...props} actions={actions} resourceEmbedded={resourceEmbedded} mobileNavigation={mobileNavigation}
    workbenchSidebarHidden={!workbenchPanel || overlayPage} overlayPage={overlayPage} />;
}

function HiddenNativeUpdateBadge() { return null; }

function watchOfficialView(slots, name, find, component) {
  let current, original;
  const restore = () => {
    if (current?.component === component) current.component = original;
  };
  const update = () => {
    const next = find(slots);
    if (next === current) return;
    restore();
    current = next;
    original = next?.component;
    if (next) next.component = component;
  };
  update();
  const unsubscribe = slots.subscribe(name, update);
  return () => { unsubscribe(); restore(); };
}

function SkipPreviewNotice({ complete }) {
  const completed = useRef(false);
  useEffect(() => {
    if (completed.current) return;
    completed.current = true;
    complete();
  }, [complete]);
  return null;
}

export function mountShellUi(ctx){
  mountToolsPage(ctx);
  ctx.effect(() => {
    const layout = ctx.layout;
    const rootEntry = ctx.slots.entries('root').find(entry => entry.children?.sidebar);
    const frame = rootEntry?.store?.create();
    const toggle = layout.toggleSidebar;
    const select = layout.selectPanel;
    function toggleWorkbenchSidebar() {
      if (isWorkbenchPanel(layout.panelInfo.getSnapshot().activePanelId) && !workbenchPageOpen()) toggle.call(layout);
    }
    function selectWorkbenchDestination(panel) {
      const current = layout.panelInfo.getSnapshot().activePanelId;
      const keepNarrow = (!isWorkbenchPanel(current) || !isWorkbenchPanel(panel)) && frame?.getSnapshot().layoutInfo.narrowExpanded;
      select.call(layout, panel);
      // The official navigation closes its narrow drawer on every panel selection.
      if (keepNarrow && !frame.getSnapshot().layoutInfo.narrowExpanded) toggle.call(layout);
    }
    layout.toggleSidebar = toggleWorkbenchSidebar;
    layout.selectPanel = selectWorkbenchDestination;
    return () => {
      if (layout.toggleSidebar === toggleWorkbenchSidebar) layout.toggleSidebar = toggle;
      if (layout.selectPanel === selectWorkbenchDestination) layout.selectPanel = select;
    };
  });
  // The native shell already omits this browser onboarding step.
  if (!('dshDesktop' in globalThis)) {
    ctx.slots.inject('settings.onboarding', () => ctx.slots.register({
      name: 'settings.onboarding', id: 'welcome-notice', order: -100, priority: -10,
    }, SkipPreviewNotice));
  }
  for(const [name,owns,component] of [['root','sidebar',ResponsiveAppFrame],['sidebar','sidebar.workspaces',SidebarRoot]])ctx.effect(()=>{
    const entry=ctx.slots.entries(name).find(item=>item.children?.[owns]);if(!entry)throw Error('Official shell entry is unavailable: '+name);
    const original=entry.component;entry.component=component;return ()=>{if(entry.component===component)entry.component=original;};
  });
  // Published Hosts can declare fewer child slots than the bundled view.
  function CompatibleSettingsRoot({ renderSlot, renderFactorySlot, ...props }) {
    const children = findSettingsShell(ctx.slots)?.children;
    const hasSlot = name => Object.hasOwn(children ?? {}, name);
    return <SettingsRoot {...props}
      renderSlot={(name, owner, options) => hasSlot(name) ? renderSlot(name, owner, options) : options?.fallback}
      renderFactorySlot={(name, owner) => name === 'settings.section.view' && hasSlot('settings.section')
        ? renderSlot('settings.section', { close: owner.close }, { only: owner.id })
        : renderFactorySlot?.(name, owner)}
    />;
  }
  // The official settings shell can arrive after the client's access policy.
  ctx.effect(() => watchOfficialView(ctx.slots, SETTINGS_SHELL_SLOT, findSettingsShell, CompatibleSettingsRoot));
  // Stock Desktop owns the OS update channel and its native badge. Only the
  // BenchGo shell provides the separate apply/restart bridge.
  const badgeSlot = 'sidebar.toggle.badge';
  if (!globalThis.dshDesktop || typeof globalThis.dshDesktop.updates?.apply === 'function') {
    ctx.effect(() => watchOfficialView(ctx.slots, badgeSlot,
      slots => slots.entries(badgeSlot).find(entry => entry.locale === 'settings'), HiddenNativeUpdateBadge));
  }
  // Preserve the official stable bound translators, including already-mounted views.
  ctx.effect(()=>{
    const locale=ctx.locale,original=locale.translate;
    if(typeof original!=='function')throw Error('Official locale translation adapter is unavailable');
    const translate=recentTranslation(locale,original);
    locale.translate=translate;return ()=>{if(locale.translate===translate)locale.translate=original;};
  });
}
