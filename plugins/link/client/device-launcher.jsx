import { Tooltip } from '../../shared/client/ui/tooltip.jsx';
import { holdInert } from '../../shared/client/inert.mjs';
import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { UIIcon } from '../../base/client/iconsax.jsx';
import { readJsonResponse } from '../../base/client/http-response.mjs';
import { connectDeviceNavigation, deviceLauncherMode } from './device-navigation.mjs';
import { observeHostTheme, readHostTheme } from './device-theme.mjs';
import { DeviceLoading } from './device-loading.jsx';

/** The desktop shell keeps its local page and unsent drafts mounted. */
export function DeviceLauncher({ compact = false, label = '', resourceActions = false, workbench = false, current = false, onPageOpen, LauncherTooltip = Tooltip }) {
  const [url, setUrl] = useState(''), [open, setOpen] = useState(false), [busy, setBusy] = useState(false), [error, setError] = useState('');
  const dialog = useRef(null), frame = useRef(null), gate = useRef(false);
  const [navigation, setNavigation] = useState(null);
  const [integratedNavigation, setIntegratedNavigation] = useState(false);
  const navigationController = useRef(null);
  const [localName, setLocalName] = useState('');
  const mode = deviceLauncherMode();
  const paired = mode === 'remote' && globalThis.__DSH_LINK_GROUP_RESOURCES__;
  const [frameReady, setFrameReady] = useState(false);
  const [actionsReady, setActionsReady] = useState(false), [reconnectId, setReconnectId] = useState('');
  const [manageDevice, setManageDevice] = useState(null);
  const [theme, setTheme] = useState(() => readHostTheme());
  const workbenchPage = workbench && document.documentElement?.hasAttribute?.('data-windows-titlebar');
  useLayoutEffect(() => {
    if (!workbenchPage) return;
    const returnToWorkbench = () => setOpen(false);
    const onTool = event => {
      const button = event.target.closest?.('.cmd-workbench-rail :is(button, a)');
      if (button && !button.matches('.cmd-workbench-open, .dsh-device-launcher, .dsh-device-launcher-target')) setOpen(false);
    };
    document.addEventListener('click', onTool, true);
    document.addEventListener('benchgo:workbench-open', returnToWorkbench);
    return () => {
      document.removeEventListener('click', onTool, true);
      document.removeEventListener('benchgo:workbench-open', returnToWorkbench);
    };
  }, [workbenchPage]);
  useLayoutEffect(() => {
    if (!workbenchPage || !open) return;
    const closePage = onPageOpen?.('devices');
    const shell = document.querySelector('.cmd-shell-frame');
    const rail = shell?.querySelector(':scope > .cmd-workbench-rail');
    const blocked = [...(shell?.children ?? []), document.querySelector('[data-sidebar-toggle]')]
      .filter(node => node && node !== rail && !node.matches('.cmd-workbench-outline, [data-rightbar-col]'));
    const releaseBackground = holdInert(blocked);
    return () => {
      closePage?.();
      releaseBackground();
    };
  }, [workbenchPage, open, onPageOpen]);
  useEffect(() => {
    if (!compact || mode === 'remote') return;
    const controller = new AbortController();
    const requestUrl = new URL('/api/commander-devices', location.origin);
    const refresh = () => {
      void fetch(requestUrl, { method: 'POST', credentials: 'same-origin', signal: controller.signal,
        headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'devices' }) })
        .then(response => readJsonResponse(response, requestUrl))
        .then(value => setLocalName(value.devices?.find(device => device.kind === 'local')?.name || ''))
        .catch(() => {});
    };
    refresh();
    document.addEventListener('benchgo:devices-changed', refresh);
    return () => { controller.abort(); document.removeEventListener('benchgo:devices-changed', refresh); };
  }, [compact, mode]);
  useEffect(() => observeHostTheme(setTheme), []);
  const syncTheme = () => { if (url) frame.current?.contentWindow?.postMessage({ type: 'dsh-devices:theme', theme, background: globalThis.getComputedStyle?.(dialog.current)?.backgroundColor }, new URL(url).origin); };
  useEffect(syncTheme, [url, theme]);
  useEffect(() => {
    const controller = connectDeviceNavigation({ onChange: setNavigation, ready: compact });
    navigationController.current = controller;
    return () => { controller.dispose(); navigationController.current = null; };
  }, [compact]);
  useEffect(() => {
    if (!dialog.current) return;
    if (open && !dialog.current.open) {
      if (workbenchPage) dialog.current.show();
      else dialog.current.showModal();
    }
    else if (!open && dialog.current.open) dialog.current.close();
    if (!open) {
      setReconnectId('');
      setManageDevice(null);
      if (url) frame.current?.contentWindow?.postMessage({ type: 'dsh-devices:closed' }, new URL(url).origin);
    }
  }, [open, url, workbenchPage]);
  useEffect(() => {
    if (!open || !url || !actionsReady || !reconnectId) return;
    frame.current?.contentWindow?.postMessage({ type: 'dsh-devices:reconnect', deviceId: reconnectId }, new URL(url).origin);
    setReconnectId('');
  }, [open, url, actionsReady, reconnectId]);
  useEffect(() => {
    if (!open || !url || !actionsReady || !manageDevice) return;
    frame.current?.contentWindow?.postMessage({ type: 'dsh-devices:manage', ...manageDevice }, new URL(url).origin);
    setManageDevice(null);
  }, [open, url, actionsReady, manageDevice]);
  useEffect(() => {
    if (!url) return;
    const returned = event => {
      if (event.source !== frame.current?.contentWindow || event.origin !== new URL(url).origin) return;
      if (event.data?.type === 'dsh-devices:theme-ready') syncTheme();
      if (event.data?.type === 'dsh-devices:actions-ready') setActionsReady(true);
      if (event.data?.type === 'dsh-devices:directory-changed') document.dispatchEvent(new Event('benchgo:devices-changed'));
      if (event.data?.type === 'dsh-devices:return-local') setOpen(false);
      if (!paired && event.data?.type === 'dsh-devices:select' && typeof event.data.deviceId === 'string' && event.data.deviceId) {
        setOpen(false);
        document.dispatchEvent(new CustomEvent('benchgo:device-select', { detail: { deviceId: event.data.deviceId, reopen: event.data.reopen === true } }));
      }
      if (event.data?.type === 'dsh-devices:workbench-navigation') setIntegratedNavigation(event.data.ready === true);
    };
    window.addEventListener('message', returned);
    return () => window.removeEventListener('message', returned);
  }, [url, theme, paired]);
  const launch = useCallback(async () => {
    setOpen(true); setError('');
    if (url || gate.current) return;
    if (paired) {
      const target = new URL('device-center/', document.baseURI);
      target.searchParams.set('theme', theme);
      setUrl(target.href); return;
    }
    gate.current = true; setBusy(true);
    try {
      const requestUrl = new URL('/api/commander-devices', location.origin);
      const response = await fetch(requestUrl, { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'launch', parentOrigin: location.origin }) });
      const value = await readJsonResponse(response, requestUrl);
      if (value.error) throw new Error(typeof value.error === 'string' ? value.error : value.error.message || '设备中心暂时无法打开');
      const target = new URL(value.url, location.origin);
      const local = target.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(target.hostname);
      const hosted = target.origin === location.origin && target.protocol === 'https:' && target.pathname.startsWith('/devices/');
      if (!(mode === 'cloud' ? hosted : local || hosted)) throw new Error('设备中心地址无效');
      target.searchParams.set('parentOrigin', location.origin); target.searchParams.set('theme', theme);
      if (window.parent === window && document.documentElement?.hasAttribute?.('data-windows-titlebar')) {
        const options = new URLSearchParams(target.hash.slice(1));
        options.set('reuseWorkbench', '1');
        target.hash = options.toString();
      }
      setUrl(target.href);
    } catch (reason) { setError(reason.message); } finally { gate.current = false; setBusy(false); }
  }, [url, mode, theme, paired]);
  useEffect(() => {
    if (!resourceActions || mode === 'remote' && !paired) return;
    const manage = event => {
      const { deviceId, hostId, terminal } = event.detail ?? {};
      if (typeof deviceId !== 'string' || !deviceId) return;
      setManageDevice({ deviceId, hostId, terminal: terminal === true });
      void launch();
    };
    document.addEventListener('benchgo:device-manage', manage);
    return () => document.removeEventListener('benchgo:device-manage', manage);
  }, [resourceActions, launch, mode, paired]);
  useEffect(() => {
    if (paired || compact || window.parent !== window || !document.documentElement?.hasAttribute?.('data-windows-titlebar')) return;
    const reconnect = event => {
      const id = event.detail?.deviceId;
      if (typeof id !== 'string' || !id) return;
      setReconnectId(id);
      void launch();
    };
    document.addEventListener('benchgo:device-ssh-auth', reconnect);
    return () => document.removeEventListener('benchgo:device-ssh-auth', reconnect);
  }, [compact, launch, paired]);
  if (!compact && mode === 'remote' && !navigation && !paired) return null;
  const showDevices = () => navigationController.current?.showDevices();
  const currentName = navigation?.name || (mode === 'remote' ? globalThis.__DSH_LINK_HOST_NAME__ || '当前设备' : localName || '本机');
  const canOpen = navigation || paired || mode !== 'remote';
  const buttonLabel = navigation || compact && canOpen ? '切换设备：' + currentName : compact ? '当前工作台：' + currentName : '设备中心';
  return <>
    <LauncherTooltip label={compact ? currentName : navigation?.name || '设备中心'} side={workbench ? 'right' : 'top'}>
      <button type="button" className={'cmd-search-toggle dsh-device-launcher' + (compact ? ' dsh-device-launcher-compact' : '')}
        aria-label={buttonLabel} disabled={!canOpen}
      aria-haspopup={canOpen && !navigation ? 'dialog' : undefined} aria-expanded={workbenchPage && !navigation ? open : undefined}
      aria-current={current && !navigation ? 'page' : undefined} onClick={navigation ? showDevices : launch}>
        <UIIcon name="link" size={16} />{compact ? <><span className="dsh-current-device-name">{currentName}</span>{canOpen && <UIIcon name="chevronDown" size={11} />}</> : label}
      </button>
    </LauncherTooltip>
    {!compact && paired && navigation && <LauncherTooltip label="设备中心" side={workbench ? 'right' : 'top'}><button type="button" className="cmd-search-toggle dsh-device-launcher-target" aria-label="设备中心" aria-haspopup="dialog" aria-current={current ? 'page' : undefined} onClick={launch}><UIIcon name="devices" size={16} /></button></LauncherTooltip>}
    {createPortal(<dialog ref={dialog} className="dsh-device-dialog" data-workbench-page={workbenchPage || undefined} data-theme={theme} aria-label="设备中心" onCancel={() => setOpen(false)} onClose={event => { if (event.currentTarget.open) return; setOpen(false); document.dispatchEvent?.(new Event('benchgo:devices-changed')); }}><style>{'.dsh-device-dialog{position:fixed;inset:0;width:100vw;height:100dvh;max-width:none;max-height:none;margin:0;padding:0;border:0;background:var(--dsw-alias-bg-base,#fff);color:var(--dsw-alias-label-primary,#202020);color-scheme:light}html[data-windows-titlebar] .dsh-device-dialog{top:var(--dsh-windows-titlebar-height,40px);height:calc(100dvh - var(--dsh-windows-titlebar-height,40px))}html[data-fullscreen] .dsh-device-dialog[data-workbench-page]{top:0;height:100dvh}.dsh-device-dialog[data-workbench-page]{left:var(--cmd-workbench-rail-width,46px);width:calc(100vw - var(--cmd-workbench-rail-width,46px));z-index:29}.dsh-device-dialog::backdrop{background:#10182088}html[data-windows-titlebar] .dsh-device-dialog::backdrop{background:transparent}.dsh-device-dialog[open]{display:flex;flex-direction:column}.dsh-device-dialog-header{display:flex;align-items:center;justify-content:flex-start;gap:2px;flex:none;min-height:38px;padding:5px max(14px,env(safe-area-inset-right)) 5px max(14px,env(safe-area-inset-left));border-bottom:1px solid #8883;background:inherit;font-size:12px;line-height:1.5;font-family:inherit}.dsh-device-dialog-header button,.dsh-device-dialog-error button{display:inline-flex;align-items:center;gap:6px;padding:6px 10px;border:0;border-radius:7px;background:transparent;color:inherit;font:inherit;cursor:pointer}.dsh-device-dialog-header button:hover{background:#8882}.dsh-device-dialog-header>button{padding:6px}.dsh-device-dialog iframe{display:block;flex:1;width:100%;min-height:0;border:0}.dsh-device-dialog-error{display:grid;justify-items:center;align-content:center;flex:1;padding:24px;gap:12px;font-size:13px}.dsh-device-dialog-error p{max-width:420px;overflow-wrap:anywhere}.dsh-device-dialog-error button{border:1px solid #8884}.dsh-device-dialog :focus-visible{outline:2px solid #2c6ee8;outline-offset:2px}.dsh-device-dialog-header.dsh-device-dialog-ready{display:none}@media(max-width:767px){.dsh-device-dialog-header.dsh-device-dialog-integrated{display:none}}.dsh-device-dialog[data-theme=dark]{background:var(--dsw-alias-bg-base,#151517);color:var(--dsw-alias-label-primary,#ededed);color-scheme:dark}'}</style><header className={`dsh-device-dialog-header${frameReady && (!paired || actionsReady) ? ' dsh-device-dialog-ready' : ''}${integratedNavigation ? ' dsh-device-dialog-integrated' : ''}`}>{!workbenchPage && <button type="button" aria-label="返回工作台" onClick={() => setOpen(false)}><UIIcon name="chevronLeft" size={16} /></button>}<span>设备中心</span></header>{url ? <><div hidden={frameReady}><DeviceLoading label="正在打开设备中心…" /></div><iframe ref={frame} style={frameReady ? undefined : { position: 'absolute', visibility: 'hidden' }} src={url} title="BenchGo设备中心" allow="clipboard-read; clipboard-write; microphone" referrerPolicy="no-referrer" onLoad={() => { setFrameReady(true); setIntegratedNavigation(false); syncTheme(); }} /></> : <div className="dsh-device-dialog-error">{!error && <DeviceLoading label="正在打开设备中心…" />}<p hidden={!error} role={error ? 'alert' : 'status'}>{error || (busy ? '正在打开设备中心…' : '准备打开设备中心')}</p>{error && mode !== 'remote' && <button type="button" onClick={launch} disabled={busy}>重试</button>}</div>}</dialog>, document.body)}
  </>;
}
