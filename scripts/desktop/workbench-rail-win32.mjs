import { createRequire } from 'node:module';
import { join } from 'node:path';
import { railSpans } from '../../plugins/base/client/workbench-rail-geometry.mjs';

let win32;
function loadWin32() {
  // Reuse the native bridge shipped in the desktop runtime payload.
  const requireRuntime = createRequire(join(process.resourcesPath, 'app.asar', 'dsh', 'package.json'));
  const koffi = requireRuntime('koffi');
  const user = koffi.load('user32.dll'), gdi = koffi.load('gdi32.dll'), dwm = koffi.load('dwmapi.dll');
  const rect = koffi.struct({ left: 'int32_t', top: 'int32_t', right: 'int32_t', bottom: 'int32_t' });
  const point = koffi.struct({ x: 'int32_t', y: 'int32_t' });
  return {
    client: user.func('GetClientRect', 'int', ['void *', koffi.out(koffi.pointer(rect))]),
    bounds: user.func('GetWindowRect', 'int', ['void *', koffi.out(koffi.pointer(rect))]),
    origin: user.func('ClientToScreen', 'int', ['void *', koffi.inout(koffi.pointer(point))]),
    dpi: user.func('uint32_t GetDpiForWindow(void *)'),
    setRegion: user.func('int SetWindowRgn(void *, void *, int)'),
    makeRegion: gdi.func('void *ExtCreateRegion(void *, uint32_t, const uint8_t *)'),
    deleteRegion: gdi.func('int DeleteObject(void *)'),
    getAttribute: dwm.func('int DwmGetWindowAttribute(void *, uint32_t, _Out_ uint32_t *, uint32_t)'),
    setAttribute: dwm.func('int DwmSetWindowAttribute(void *, uint32_t, const uint32_t *, uint32_t)'),
  };
}

function regionData(width, height, xOffset, yOffset, scale, rail) {
  const spans = [];
  for (let y = 0; y < height; y++) {
    const row = railSpans((y + .5) / scale, width / scale, height / scale, rail)
      .map(([left, right]) => [Math.round(left * scale) + xOffset, Math.round(right * scale) + xOffset]);
    const top = y + yOffset;
    const previous = spans.at(-1);
    if (row.length === 1 && previous?.[0] === row[0][0] && previous[2] === row[0][1] && previous[3] === top) {
      previous[3]++;
    } else {
      for (const [left, right] of row) if (left < right) spans.push([left, top, right, top + 1]);
    }
  }
  // RGNDATAHEADER, followed by nonoverlapping RECTs ordered top to bottom and left to right.
  const data = Buffer.allocUnsafe(32 + spans.length * 16);
  const header = [32, 1, spans.length, spans.length * 16, xOffset, yOffset, xOffset + width, yOffset + height];
  for (const [index, value] of header.entries()) data.writeInt32LE(value, index * 4);
  for (const [index, span] of spans.entries()) {
    for (const [field, value] of span.entries()) data.writeInt32LE(value, 32 + index * 16 + field * 4);
  }
  return data;
}

export function createWindowsRailShape(window) {
  win32 ??= loadWin32();
  const hwnd = window.getNativeWindowHandle().readBigUInt64LE();
  const originalAttributes = new Map();
  let geometry;
  let applying = false;
  const attributes = [
    [2, 1, 0], // DWMWA_NCRENDERING_POLICY / DWMNCRP_DISABLED
    [33, 1, 0], // DWMWA_WINDOW_CORNER_PREFERENCE / DWMWCP_DONOTROUND
    [34, 0xfffffffe, 0xffffffff], // DWMWA_BORDER_COLOR / DWMWA_COLOR_NONE
    [38, 1, 0], // DWMWA_SYSTEMBACKDROP_TYPE / DWMSBT_NONE
  ];
  const apply = (rail, pinned) => {
    if (pinned) {
      if (!geometry) return;
      geometry = undefined;
      win32.setRegion(hwnd, null, 1);
      for (const [id, value] of originalAttributes) win32.setAttribute(hwnd, id, [value], 4);
      originalAttributes.clear();
      return;
    }
    if (window.isMinimized()) return;
    const bounds = {}, client = {}, origin = { x: 0, y: 0 };
    if (!win32.bounds(hwnd, bounds) || !win32.client(hwnd, client) || !win32.origin(hwnd, origin)) return;
    const width = client.right, height = client.bottom;
    const x = origin.x - bounds.left, y = origin.y - bounds.top;
    const scale = win32.dpi(hwnd) / 96 * window.webContents.getZoomFactor();
    if (width <= 0 || height <= 0 || scale <= 0) return;
    const next = [width, height, x, y, scale, rail?.top, rail?.height, rail?.grip].join(',');
    if (next === geometry) return;
    if (!geometry) {
      for (const [id, value, fallback] of attributes) {
        const previous = [0];
        const result = win32.getAttribute(hwnd, id, previous, 4);
        if (win32.setAttribute(hwnd, id, [value], 4) === 0) originalAttributes.set(id, result === 0 ? previous[0] : fallback);
      }
    }
    const data = regionData(width, height, x, y, scale, rail);
    const region = win32.makeRegion(null, data.length, data);
    if (!region) throw new Error('Could not create the BenchGo window region');
    const previous = geometry;
    geometry = next;
    if (!win32.setRegion(hwnd, region, 1)) {
      geometry = previous;
      win32.deleteRegion(region);
      throw new Error('Could not apply the BenchGo window region');
    }
  };
  return (rail, pinned) => {
    // SetWindowRgn sends window-position messages synchronously.
    if (applying) return;
    applying = true;
    try { apply(rail, pinned); }
    finally { applying = false; }
  };
}
