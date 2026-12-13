import {readFile} from 'node:fs/promises';
import {dirname, join} from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {build as esbuild} from 'esbuild';
const linkIcon = JSON.parse(await readFile(new URL('../client/assets/iconsax/catalog.json', import.meta.url), 'utf8')).link.linear.replace('<svg ', '<svg aria-hidden="true" ').replaceAll('width="24"', 'width="16"').replaceAll('height="24"', 'height="16"');
const once=(source,before,after)=>{if(source.split(before).length!==2)throw Error('Official shell changed: '+before.slice(0,80));return source.replace(before,after);};
export function shellUi(){return {name:'commander-shell-ui',setup(build){
  build.onLoad({filter:/ui-settings-general[\\/]src[\\/]client[\\/]SettingsRoot\.tsx$/},async({path})=>{
    let source=(await readFile(path,'utf8')).replaceAll('\r\n','\n');
    source=once(source,"import clsx from 'clsx'", "import { createPortal } from 'react-dom'\nimport clsx from 'clsx'");
    const destination=fileURLToPath(new URL('../client/workbench-destination.mjs',import.meta.url));
    source=once(source,"import clsx from 'clsx'", `import { showWorkbenchPage } from ${JSON.stringify(destination)}\nimport clsx from 'clsx'`);
    source=once(source,'  onClose: () => void\n}', '  onClose: () => void\n  page?: boolean\n}');
    source=once(source,'activeId, onSelect, onClose }: PanelProps)', 'activeId, onSelect, onClose, page = false }: PanelProps)');
    source=once(source,'  useModalLayer(panel, true, onClose)', '  useModalLayer(panel, !page, onClose)\n  useLayoutEffect(() => {\n    if (page) (panel.current?.querySelector<HTMLElement>("[data-modal-autofocus]") ?? panel.current)?.focus({ preventScroll: true })\n  }, [page])');
    source=once(source,'  return (\n    <div className={css.overlay} role="presentation">\n      <div className={css.mask} aria-hidden="true" onClick={onClose} />\n      <div ref={panel} tabIndex={-1} data-shortcut-modal="settings" className={css.panel} role="dialog" aria-modal="true" aria-labelledby={titleId}>',
      '  const content = (\n      <div ref={panel} tabIndex={-1} data-shortcut-modal={page ? undefined : "settings"} className={clsx(css.panel, page && "cmd-settings-page")} role={page ? "region" : "dialog"} aria-modal={page ? undefined : true} aria-labelledby={titleId}>');
    source=once(source,'      </div>\n    </div>\n  )\n}\n\n/**\n * Render the settings trigger', '      </div>\n  )\n  return page ? content : <div className={css.overlay} role="presentation"><div className={css.mask} aria-hidden="true" onClick={onClose} />{content}</div>\n}\n\n/**\n * Render the settings trigger');
    source=once(source,'  const { close, openSection } = actions', [
      '  const { close, openSection } = actions',
      '  const settingsSeat = open ? document.querySelector("[data-plus-center]") : null',
      '  useLayoutEffect(() => { if (settingsSeat) return showWorkbenchPage("settings") }, [settingsSeat])',
      '  useEffect(() => {',
      '    if (!settingsSeat) return',
      '    const returnToWorkbench = () => { close() }',
      '    const followRail = (event: MouseEvent) => {',
      '      if (event.target instanceof Element && event.target.closest(".cmd-workbench-rail :is(button, a):not(.cmd-settings, .cmd-workbench-open)")) close()',
      '    }',
      '    document.addEventListener("benchgo:workbench-open", returnToWorkbench)',
      '    document.addEventListener("click", followRail, true)',
      '    return () => {',
      '      document.removeEventListener("benchgo:workbench-open", returnToWorkbench)',
      '      document.removeEventListener("click", followRail, true)',
      '    }',
      '  }, [settingsSeat, close])',
    ].join('\n'));
    const settingsPanel = source.match(/      \{open && \(\n        <Portal>\n([\s\S]*?)\n        <\/Portal>\n      \)\}/u);
    if (!settingsPanel) throw Error('Official settings panel portal changed');
    source=once(source,settingsPanel[0], [
      '      {open && (settingsSeat ? createPortal(',
      settingsPanel[1].replace('<SettingsPanel','<SettingsPanel page'),
      '        , settingsSeat) : <Portal>',
      settingsPanel[1],
      '        </Portal>)}',
    ].join('\n'));
    // The stock desktop owns its update actions. Preserve its original controls
    // and connection priority there, without duplicating the BenchGo updater.
    source=once(source,'className={clsx(css.triggerRow, !wide && css.railRow)}', "className={clsx(css.triggerRow, !wide && css.railRow, 'cmd-sidebar-footer')}");
    const status=source.match(/        <ConnectionIndicator\n[\s\S]*?          t=\{t\} view=\{desktopUpdate\} onOpen=\{openDesktopUpdate\} \/>/u)?.[0];
    if(!status)throw Error('Official settings status controls changed');
    const connection=once(status.slice(0,status.indexOf('        <DesktopUpdateIndicator')).trimEnd(),
      "state={wide && desktopUpdate.presentation?.phase !== 'installing' ? connectionIndicator : undefined}",
      'state={wide ? connectionIndicator : undefined}');
    source=once(source,status,'');
    source=once(source,'  const desktopUpdate = useDesktopUpdate(state => state)', [
      '  const stockDesktop = globalThis.dshDesktop && typeof globalThis.dshDesktop.updates?.apply !== "function"',
      '  const desktopUpdate = useDesktopUpdate?.(state => state)',
    ].join('\n'));
    // An automatic step may arrive after the user has opened settings on a slow Host.
    source=once(source,'    : onboardingActive\n','    : !open && onboardingActive\n');
    const closeForOnboarding=source.match(/  const onboardingStepSeen = useRef\(onboardingStep\)\n[\s\S]*?  \}, \[onboardingStep, open, close\]\)\n\n/u)?.[0];
    if(!closeForOnboarding)throw Error('Official settings onboarding arbitration changed');
    source=once(source,closeForOnboarding,'');
    source=once(source,"        {renderSlot('settings.launcher', {", [
      '        <div className="cmd-sidebar-status">',
      '        {stockDesktop && desktopUpdate ? <>', status, '        </> : (', connection, '        )}',
      '        </div>', "        {renderSlot('settings.launcher', {",
    ].join('\n'));
    source=once(source,'function navIcon(id: string) {',
      'function navIcon(id: string) {\n'+
      '  if (id === "link") return <span className={css.navIcon} style={{ display: "inline-flex", width: 16, height: 16 }} aria-hidden="true" dangerouslySetInnerHTML={{ __html: '+JSON.stringify(linkIcon)+' }} />\n'+
      '  if (id === "media") return <svg className={css.navIcon} width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M6 5h12" /><rect x="3" y="8" width="18" height="13" rx="3" /><path d="m10 11.5 5 3-5 3z" /></svg>\n'+
      '  if (id === "harness-tools") return <svg className={css.navIcon} width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2" /><path d="m7 9 3 3-3 3M13 15h4" /></svg>');
    return {contents:source,loader:'tsx',resolveDir:dirname(path)};
  });
  build.onLoad({filter:/ui-primitives[\\/]src[\\/]client[\\/]Tooltip\.tsx$/},async({path})=>{
    let source=(await readFile(path,'utf8')).replaceAll('\r\n','\n');
    source=once(source,'  const visible = pos !== null && !disabled', '  const visible = pos !== null && !disabled\n  const workbenchRail = visible && !!anchor.current?.closest(".cmd-workbench-rail")');
    source=once(source,'    let anchorRect = pos', [
      '    let anchorRect = pos',
      '    const rail = workbenchRail ? anchor.current?.closest<HTMLElement>(".cmd-workbench-rail") : null',
      '    const leftInset = rail?.hasAttribute("data-native-edge") ? rail.getBoundingClientRect().right : 0',
    ].join('\n'));
    source=once(source,'        anchor: anchorRect, width: size.inlineSize, height: size.blockSize,\n        viewportWidth: window.innerWidth, viewportHeight: window.innerHeight, side, align, gap,',
      '        anchor: { left: anchorRect.left - leftInset, right: Math.max(leftInset ? 2 : 0, anchorRect.right - leftInset), top: anchorRect.top, bottom: anchorRect.bottom }, width: size.inlineSize, height: size.blockSize,\n        viewportWidth: window.innerWidth - leftInset, viewportHeight: window.innerHeight, side: leftInset ? "right" : side, align, gap,');
    source=once(source,'placement.left + offsetX','placement.left + offsetX + leftInset');
    source=once(source,'  }, [align, gap, pos, side, suppressed, visible])','  }, [align, gap, pos, side, suppressed, visible, workbenchRail])');
    source=once(source,'    if (!openOnClick || !visible) return','    if ((!openOnClick && !workbenchRail) || !visible) return');
    source=once(source,'  }, [dismiss, openOnClick, visible])','  }, [dismiss, openOnClick, visible, workbenchRail])');
    source=once(source,'      id={openOnClick ? id : undefined}','      id={openOnClick || workbenchRail ? id : undefined}\n      data-benchgo-rail-tooltip={workbenchRail || undefined}');
    source=once(source,"        'aria-describedby': openOnClick && visible","        'aria-describedby': (openOnClick || workbenchRail) && visible && !suppressed");
    source=once(source,'      {portal ? (content !== false && createPortal(content, document.body)) : content}', '      {portal || workbenchRail ? (content !== false && createPortal(content, document.body)) : content}');
    return {contents:source,loader:'tsx',resolveDir:dirname(path)};
  });
  build.onLoad({filter:/ui-sidebar[\\/]src[\\/]client[\\/]SidebarRoot\.tsx$/},async({path})=>{
    let source=(await readFile(path,'utf8')).replaceAll('\r\n','\n');
    const destination=fileURLToPath(new URL('../client/workbench-destination.mjs',import.meta.url));
    source=once(source,"import clsx from 'clsx'", `import { useSyncExternalStore } from 'react'\nimport { currentWorkbenchPage, subscribeWorkbenchPage } from ${JSON.stringify(destination)}\nimport clsx from 'clsx'`);
    // Published Hosts can use the same release number before panel icons moved
    // into a Factory. Keep its registered Factory when present; the lazy
    // fallback only exercises the old owner's child slot on older Hosts.
    source=once(source,'  & PropsRenderFactories\n', "  & PropsRenderFactories\n  & PropsRenderSlots<'sidebar.panellist'>\n");
    source=once(source,'/** Each panel row subscribes only to its own selection state. */',
      "function LegacyPanelIcon({ id, size, active, renderSlot }: { id: string; size: number; active: boolean } & PropsRenderSlots<'sidebar.panellist'>) {\n"+
      "  return renderSlot('sidebar.panellist', { size, active }, { only: id })\n"+
      '}\n\n/** Each panel row subscribes only to its own selection state. */');
    source=once(source,'setPinned, trackEntryClick, renderFactorySlot,', 'setPinned, trackEntryClick, renderFactorySlot, renderSlot,');
    source=once(source,'  const active = usePanelInfo(info => info.activePanelId === id)',
      "  const panelActive = usePanelInfo(info => info.activePanelId === id)\n"+
      '  const page = useSyncExternalStore(subscribeWorkbenchPage, currentWorkbenchPage)\n'+
      '  const active = panelActive && page === null\n'+
      '  const iconProps = { id, size: wide ? 16 : 18, active }\n'+
      '  const legacyIcon = <LegacyPanelIcon {...iconProps} renderSlot={renderSlot} />');
    source=once(source,"{renderFactorySlot('sidebar.panel.icon', { id, size: wide ? 16 : 18, active })}",
      "{renderFactorySlot?.('sidebar.panel.icon', iconProps, { fallback: legacyIcon }) ?? legacyIcon}");
    source=source.replace("{renderFactorySlot('sidebar.panel.trailing',", "{renderFactorySlot?.('sidebar.panel.trailing',");
    source=once(source,'                  renderFactorySlot={renderFactorySlot}',
      '                  renderFactorySlot={renderFactorySlot}\n                  renderSlot={renderSlot}');
    source=once(source,"import clsx from 'clsx'", "import { createPortal } from 'react-dom'\nimport clsx from 'clsx'");
    source=once(source,"  const toggleLabel = collapsed ? t('toggle.open') : t('toggle.collapse')", "  const [captionCollapsed, setCaptionCollapsed] = useState<boolean | null>(null)\n  useEffect(() => {\n    if (!document.documentElement.hasAttribute('data-windows-titlebar')) return\n    const sync = (event: Event) => { const value = (event as CustomEvent).detail?.collapsed; setCaptionCollapsed(typeof value === 'boolean' ? value : null) }\n    document.addEventListener('benchgo:desktop-sidebar-state', sync)\n    return () => document.removeEventListener('benchgo:desktop-sidebar-state', sync)\n  }, [])\n  const toggleLabel = (captionCollapsed ?? collapsed) ? t('toggle.open') : t('toggle.collapse')");
    source=once(source,'        onClick={() => { toggleSidebar() }}', "        onClick={() => {\n          if (windowsTitlebar && !document.dispatchEvent(new Event('benchgo:sidebar-toggle', { cancelable: true }))) return\n          toggleSidebar()\n        }}");
    // The one caption control must stay usable while a retained remote page
    // makes the local shell inert. Keep the official button, tooltip and action.
    source=once(source,'{!darwinDesktop && toggle}', '{!darwinDesktop && (windowsTitlebar ? createPortal(toggle, document.body) : toggle)}');
    source=once(source,'const wide = drawer || (windowsTitlebar ? !collapsed : !collapsed || !settled)','const wide = drawer || !collapsed');
    source=once(source,'style={wide ? { width: !drawer && collapsed ? lastWideWidth.current : width } : undefined}', "style={{ width: '100%', minWidth: 0 }}");
    source=once(source,'css.root, !wide && css.collapsed, !wide && animateRail.current && css.railIn,', "css.root, 'cmd-shell-sidebar', !wide && css.collapsed,");
    // The web rail centers this row with a transform. On Windows that would
    // contain the fixed caption toggle inside the clipped, zero-width sidebar.
    source=once(source,'<div className={css.logoRow} data-window-drag>',
      '<div className={css.logoRow} style={windowsTitlebar ? { transform: \'none\' } : undefined} data-window-drag>');
    // Let the workspace slot place the official panel controls in the rail.
    const railTooltip=fileURLToPath(new URL('../client/workbench-rail-tooltip.jsx',import.meta.url));
    source=once(source,"import clsx from 'clsx'", `import { WorkbenchRailTooltip } from ${JSON.stringify(railTooltip)}\nimport clsx from 'clsx'`);
    const panelTooltip = source.match(/      <Tooltip label=\{label\} delayMs=\{500\} disabled=\{wide\}>\n[\s\S]*?\n      <\/Tooltip>/u)?.[0];
    if (!panelTooltip) throw Error('Official panel tooltip changed');
    source=once(source,panelTooltip,panelTooltip.replaceAll('Tooltip','WorkbenchRailTooltip'));
    const panels=source.match(/          \{panels\.length > 0 && \(\n[\s\S]*?          \)\}\n(?=          <div className=\{css\.regionArea\}>)/u)?.[0];
    if(!panels)throw Error('Official sidebar panel navigation changed');
    const navigation=once(panels.trim().slice(1,-1),
      '<nav className={css.panelList}',
      '<nav className={css.panelList + \' cmd-sidebar-panels\'}');
    const more = navigation.match(/\{hasEntryActions && \(\n\s+<PanelMoreMenu[\s\S]*?\n\s+\)\}/u)?.[0];
    if(!more)throw Error('Official sidebar More navigation changed');
    const rail = once(once(once(navigation, more, ''),
      "panels.filter(({ id }) => id === FIXED_PANEL_ID || !hasEntryActions || !unpinned.includes(id)).map", "panels.map"),
      'canUnpin={hasEntryActions && id !== FIXED_PANEL_ID}', 'canUnpin={false}')
      .replaceAll('wide={wide}', 'wide={false}');
    source=once(source,panels,'');
    source=once(source,'  return (\n    <div\n      ref={column}', '  const panelNavigation = (\n'+rail+'\n  )\n\n  return (\n    <div\n      ref={column}');
    source=once(source,"            {renderSlot('sidebar.workspaces', {\n              wide,", "            {renderSlot('sidebar.workspaces', {\n              wide, panelNavigation,");
    return {contents:source,loader:'tsx',resolveDir:dirname(path)};
  });
  build.onLoad({filter:/ui-layout[\\/]src[\\/]client[\\/]AppFrame\.tsx$/},async({path})=>{
    let source=(await readFile(path,'utf8')).replaceAll('\r\n','\n');source=once(source,'className={css.frame}', "className={css.frame + ' cmd-shell-frame'}");
    const destination=fileURLToPath(new URL('../client/workbench-destination.mjs',import.meta.url));
    source=once(source,"import css from './AppFrame.module.css'", `import { isWorkbenchPanel } from ${JSON.stringify(destination)}\nimport css from './AppFrame.module.css'`);
    source=once(source,
      "  return <div className={css.mainPanel} data-global-panel={panelId !== null || undefined}>\n    {renderSlot('main', {}, { entryKey: panelId ?? 'conversation' })}\n  </div>",
      [
        '  const inWorkbench = isWorkbenchPanel(panelId)',
        '  const workbenchPanel = useRef<typeof panelId | undefined>(undefined)',
        '  if (inWorkbench) workbenchPanel.current = panelId',
        '  const retained = workbenchPanel.current',
        "  const workbench = useMemo(() => retained === undefined ? null : renderSlot('main', {}, { entryKey: retained ?? 'conversation' }), [renderSlot, retained])",
        '  return <>',
        '    {retained !== undefined && <div className={css.mainPanel} data-global-panel={retained !== null || undefined} data-benchgo-workbench-view hidden={!inWorkbench}>{workbench}</div>}',
        "    {!inWorkbench && <div className={css.mainPanel} data-global-panel>{renderSlot('main', {}, { entryKey: panelId })}</div>}",
        '  </>',
      ].join('\n'));
    source=once(source,'data-animating={animateTracks || undefined}', 'data-animating={!workbenchSidebarHidden && animateTracks || undefined}\n      data-workbench-sidebar-hidden={workbenchSidebarHidden || undefined}\n      data-plus-shell');
    // Embedded resources hide only the duplicate navigation. Solve the real
    // three tracks with no left column so the official workspace stays usable.
    source=once(source,"  & PropsRuntime<'root'>", "  & PropsRuntime<'root'>\n  & { resourceEmbedded?: boolean; mobileNavigation?: boolean; workbenchSidebarHidden?: boolean; overlayPage?: boolean }");
    source=once(source,'export function AppFrame({\n  useStore,', 'export function AppFrame({\n  resourceEmbedded = false,\n  mobileNavigation = false,\n  workbenchSidebarHidden = false,\n  overlayPage = false,\n  useStore,');
    source=once(source,'const drawer = sidebarOccupied && viewport < SIDEBAR_DRAWER_BREAKPOINT && !windowsTitlebar', 'const sidebarSuppressed = !sidebarOccupied || resourceEmbedded || workbenchSidebarHidden\n  const drawer = !sidebarSuppressed && viewport < SIDEBAR_DRAWER_BREAKPOINT && !windowsTitlebar');
    source=once(source,'const centeredSidebar = foldedLandscape && viewport >= SIDEBAR_DRAWER_BREAKPOINT', 'const centeredSidebar = !sidebarSuppressed && foldedLandscape && viewport >= SIDEBAR_DRAWER_BREAKPOINT');
    source=once(source,'const sidebarCollapsed = !sidebarOccupied || (narrow ? !layoutInfo.narrowExpanded : layoutInfo.sidebar === 0)', 'const sidebarPreferenceCollapsed = narrow ? !layoutInfo.narrowExpanded : layoutInfo.sidebar === 0\n  const sidebarCollapsed = sidebarSuppressed || sidebarPreferenceCollapsed');
    source=once(source,'const trackToggle = `${sidebarCollapsed}:', 'const trackToggle = `${sidebarPreferenceCollapsed}:');
    source=once(source,'const collapsedWidth = !sidebarOccupied || drawer || darwin || windowsTitlebar ? 0 : SIDEBAR_COLLAPSED', 'const collapsedWidth = sidebarSuppressed || drawer || darwin || windowsTitlebar ? 0 : SIDEBAR_COLLAPSED');
    source=once(source,'layoutInfo.rightbarTrack ? rightbarPreference : 0', '!overlayPage && layoutInfo.rightbarTrack ? rightbarPreference : 0');
    source=once(source,'data-rightbar-fullscreen={layoutInfo.rightbarFullscreen || undefined}', 'data-rightbar-fullscreen={!overlayPage && layoutInfo.rightbarFullscreen || undefined}');
    source=once(source,'{layoutInfo.rightbarShown && !layoutInfo.rightbarFullscreen', '{!overlayPage && layoutInfo.rightbarShown && !layoutInfo.rightbarFullscreen');
    // MobileWorkbench locks the content around its own in-header toggle and mask.
    source=once(source,'const drawerOpen = drawer && !sidebarCollapsed','const drawerOpen = drawer && !sidebarCollapsed && !mobileNavigation');
    source=once(source,'{drawer && <div className={css.drawerMask}', '{drawer && !mobileNavigation && <div className={css.drawerMask}');
    source=once(source,'<div className={css.sidebarCol}', '<div className={css.sidebarCol} data-plus-sidebar hidden={workbenchSidebarHidden || undefined}');
    source=once(source,'<div className={css.centerCol}', '<div className={css.centerCol} data-plus-center');
    // Only the fullscreen right panel consumes this axis. Updating an inherited
    // variable on the frame invalidates styles throughout the conversation on
    // every pointer move, even though that content does not use the variable.
    source=once(source,'function RightbarColumn(props: { children?: ReactNode; inert: boolean })', 'function RightbarColumn(props: { children?: ReactNode; inert: boolean; sidebarWidth?: number })');
    source=once(source,'<div className={css.rightbarCol} data-rightbar-col', '<div className={css.rightbarCol} style={props.sidebarWidth === undefined ? undefined : { ...{ \'--dsh-windows-sidebar-width\': `${props.sidebarWidth}px` } }} data-rightbar-col');
    source=once(source,"        ...(windowsTitlebar\n          ? { '--dsh-windows-sidebar-width': `${cols.sidebar}px` } : {}),\n",'');
    source=once(source,'<RightbarColumn inert={drawerOpen}>', '<RightbarColumn inert={drawerOpen || overlayPage || (mobileNavigation && !sidebarCollapsed)} sidebarWidth={windowsTitlebar ? cols.sidebar : undefined}>');
    return {contents:source,loader:'tsx',resolveDir:dirname(path)};
  });
  build.onLoad({filter:/[\\/]src[\\/]client[\\/](?:Tooltip|ShortcutKeys)\.module\.css$|(?:ui-layout|ui-sidebar|ui-settings-general)[\\/]src[\\/]client[\\/].*\.module\.css$/},async({path})=>{
    const result=await esbuild({stdin:{contents:'import styles from '+JSON.stringify(path)+'; export default styles;',resolveDir:dirname(path)},bundle:true,write:false,outdir:join(tmpdir(),'commander-shell-css-memory'),format:'cjs',loader:{'.css':'local-css'},logLevel:'silent'});
    const js=result.outputFiles.find(f=>f.path.endsWith('.js')),css=result.outputFiles.find(f=>f.path.endsWith('.css'));if(!js||!css)throw Error('Shell stylesheet failed');const module={exports:{}};new Function('module','exports',js.text)(module,module.exports);
    const id='commander-shell-'+path.split(/[\\/]/u).at(-1);return {loader:'js',contents:'const id='+JSON.stringify(id)+';if(!document.getElementById(id)){const style=document.createElement("style");style.id=id;style.textContent='+JSON.stringify(css.text)+';document.head.append(style);}export default '+JSON.stringify(module.exports.default)+';'};
  });
}};}
