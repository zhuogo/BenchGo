import React, { useLayoutEffect } from 'react';

const devices = {
  phone: { label: '手机', width: 390, height: 844 },
  tablet: { label: '平板', width: 768, height: 1024 },
  desktop: { label: '桌面', width: 1280, height: 800 },
};

export function DeviceControls({ device, setDevice }) {
  const number = (axis, label) => <input key={`${device.kind}:${axis}`} type="number" inputMode="numeric"
    min={1} max={4096} step={1} defaultValue={device[axis]} aria-label={label}
    onChange={event => {
      if (event.currentTarget.validity.valid && event.currentTarget.value !== '') {
        const size = event.currentTarget.valueAsNumber;
        setDevice(current => ({ ...current, [axis]: size }));
      }
    }}
    onBlur={event => { event.currentTarget.value = device[axis]; }} />;
  return <div className="bg-browser-device-controls">
    <select aria-label="预览设备" value={device.kind} onChange={event => {
      const kind = event.currentTarget.value;
      setDevice({ kind, ...devices[kind] });
    }}>
      {Object.entries(devices).map(([kind, preset]) => <option key={kind} value={kind}>{preset.label}</option>)}
    </select>
    {number('width', '视口宽度（像素）')}
    <span aria-hidden="true">×</span>
    {number('height', '视口高度（像素）')}
    <span aria-hidden="true">px</span>
  </div>;
}

export const defaultDevice = { kind: 'phone', ...devices.phone };

/** Change the real viewport dimensions, then scale the presentation to fit the panel. */
export function useDevicePreview(frame, device, docked) {
  const viewport = frame?.parentElement;
  const content = viewport?.parentElement;
  useLayoutEffect(() => {
    if (!viewport || !content || !device) return;
    const { kind, width, height } = device;
    const fit = () => {
      const dockWidth = docked ? content.querySelector('.bg-browser-devtools')?.clientWidth ?? 0 : 0;
      const availableWidth = Math.max(1, content.clientWidth - dockWidth - 20);
      const availableHeight = Math.max(1, content.clientHeight - 20);
      viewport.style.setProperty('--bg-preview-scale', Math.min(1, availableWidth / (width + 16), availableHeight / (height + 24)));
    };
    content.classList.add('bg-browser-preview-stage');
    viewport.dataset.bgBrowserDevice = kind;
    viewport.style.setProperty('--bg-preview-width', width + 'px');
    viewport.style.setProperty('--bg-preview-height', height + 'px');
    const observer = new ResizeObserver(fit);
    observer.observe(content);
    const dock = content.querySelector('.bg-browser-devtools');
    if (dock) observer.observe(dock);
    fit();
    return () => {
      observer.disconnect();
      content.classList.remove('bg-browser-preview-stage');
      delete viewport.dataset.bgBrowserDevice;
      for (const key of ['--bg-preview-width', '--bg-preview-height', '--bg-preview-scale']) viewport.style.removeProperty(key);
    };
  }, [viewport, content, device, docked]);
}
