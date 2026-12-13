import { bootstrap, isNative, nativeDeviceCall, scan, contextUri, openWorkbench } from './api.mjs';
import { deviceName } from './pairing-state.mjs';
import { isTerminalJobResponse } from './device-state.mjs';
export const hasDeviceCenter = () => Boolean(globalThis.__DSH_DEVICE_CENTER__ || (isNative() && bootstrap()?.capabilities?.devices));
export const deviceRuntime = {
  bootstrap, isNative, scan, contextUri, openWorkbench,
  get paired() { return globalThis.__DSH_PAIRED_DEVICE_CENTER__ === true; },
  hostCall(action, input = {}, signal) {
    const actions = {
      relayTest: 'hostRelayTest',
      hostRelayTest: 'hostRelayTest',
      hostRelayPoolConfigure: 'hostRelayPoolConfigure',
      status: 'hostStatus',
      hostStatus: 'hostStatus',
      configure: 'hostConfigure',
      pairing: 'hostPairing',
      confirm: 'hostConfirm',
      reject: 'hostReject',
    };
    if (!Object.hasOwn(actions, action)) return Promise.reject(new Error('无效的设备中心操作'));
    return deviceRuntime.call(actions[action], input, signal);
  },
  clientName: () => isNative() ? deviceName(bootstrap()?.localName) : '这台电脑',
  async call(action, args = {}, signal) {
    if (isNative()) return nativeDeviceCall(action, args);
    const response = await fetch(new URL('api/devices', document.baseURI), { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...args, action }), signal });
    const result = await response.json().catch(() => ({}));
    const jobId = action === 'job' ? args.jobId || args.id : undefined;
    if (!response.ok || (result.error && !isTerminalJobResponse(result, jobId))) throw Object.assign(new Error(result.error || `设备服务返回 HTTP ${response.status}`), { code: result.code, status: response.status });
    return result;
  },
};
