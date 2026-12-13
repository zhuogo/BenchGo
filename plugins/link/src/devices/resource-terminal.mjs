import { randomUUID } from 'node:crypto';
import { PassThrough } from 'node:stream';

const terminalError = (message, status, code) => Object.assign(new Error(message), { status, code });

/** Connect Link's terminal panel to an official Harness terminal on this host. */
export function createResourceTerminals(ctx) {
  const terminals = new Map();
  const invoke = (terminal, method, args, signal) => ctx.typertGateway.invoke({
    peer: terminal.peer, namespace: 'terminal', method, args: { agentId: terminal.sessionId, ...args }, signal,
  });
  const finish = terminal => terminal.closing ??= (async () => {
    clearTimeout(terminal.timer);
    terminal.controller.abort();
    terminal.input.end();
    try { await invoke(terminal, 'close', { id: terminal.id }); }
    finally {
      terminals.delete(terminal.id);
      await terminal.peer.dispose();
    }
  })();
  const touch = terminal => {
    clearTimeout(terminal.timer);
    // Release the terminal when the viewer disconnects without sending close.
    terminal.timer = setTimeout(() => void finish(terminal).catch(() => {}), 45_000);
    terminal.timer.unref?.();
  };
  const append = (terminal, data) => {
    terminal.output += data;
    const excess = Math.max(0, terminal.output.length - 256 * 1024);
    terminal.start += excess;
    terminal.output = terminal.output.slice(excess);
  };
  const follow = async (terminal, ready) => {
    const { peer, controller, input, sessionId, id } = terminal;
    try {
      const stream = await ctx.typertGateway.stream({ peer, namespace: 'terminal', method: 'attach',
        args: { agentId: sessionId, id }, uplink: input, signal: controller.signal });
      for await (const frame of stream) {
        if (frame.type === 'snapshot') {
          append(terminal, frame.screen);
          terminal.closed = frame.info.state !== 'running';
          ready.resolve();
        }
        if (frame.type === 'output') append(terminal, frame.data);
        if (frame.type === 'state') terminal.closed = frame.info.state !== 'running';
        if (frame.type === 'ack' && frame.sequence === terminal.sequence) {
          if (frame.refusal) terminal.pending?.reject(terminalError('目标终端当前无法接收输入', 409, 'TERMINAL_NOT_WRITABLE'));
          else terminal.pending?.resolve({ ok: true });
        }
      }
      if (!controller.signal.aborted) throw terminalError('目标终端连接已断开', 503, 'TERMINAL_DISCONNECTED');
    } catch (error) { terminal.failure = error; }
    finally {
      const failure = terminal.failure ?? terminalError('目标终端已关闭', 409, 'TERMINAL_CLOSED');
      ready.reject(failure);
      terminal.pending?.reject(failure);
    }
  };
  const signalFor = (terminal, milliseconds) => AbortSignal.any([terminal.controller.signal, AbortSignal.timeout(milliseconds)]);
  const bounded = (promise, signal) => new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) abort();
    promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
  });
  const open = async (sessionId, deviceId, authorize) => {
    if (!ctx.get?.('terminalController')) throw terminalError('目标设备未启用项目终端', 422, 'UNSUPPORTED');
    const peer = ctx.connection.createPeer({ principal: { kind: 'owner' }, interactions: 'none' });
    const terminal = { id: randomUUID(), sessionId, deviceId, peer, controller: new AbortController(),
      input: new PassThrough({ objectMode: true }), start: 0, output: '', sequence: 0, closed: false };
    terminals.set(terminal.id, terminal);
    const signal = signalFor(terminal, 12_000);
    try {
      authorize();
      const info = await invoke(terminal, 'create', { request: { id: terminal.id, cols: 80, rows: 24 } }, signal);
      authorize();
      const ready = Promise.withResolvers();
      void follow(terminal, ready);
      await bounded(ready.promise, signal);
      authorize();
      touch(terminal);
      return { id: terminal.id, title: `${info.title} · ${info.cwd}` };
    } catch (error) {
      void finish(terminal).catch(() => {});
      throw error;
    }
  };
  const operate = async (deviceId, { action, id: sessionId, terminalId, offset, data, cols, rows }) => {
    const terminal = terminals.get(terminalId);
    if (terminal?.deviceId !== deviceId || terminal.sessionId !== sessionId || terminal.closing) {
      if (action === 'terminalClose') return { ok: true };
      throw terminalError('目标终端已关闭或不属于当前会话', 404, 'TERMINAL_NOT_FOUND');
    }
    if (action === 'terminalClose') { await finish(terminal); return { ok: true }; }
    if (terminal.failure) throw terminal.failure;
    touch(terminal);
    if (action === 'terminalRead') {
      const end = terminal.start + terminal.output.length;
      if (!Number.isSafeInteger(offset) || offset < 0 || offset > end)
        throw terminalError('终端读取位置无效', 400, 'INVALID_TERMINAL_OFFSET');
      const start = Math.max(terminal.start, offset);
      const output = terminal.output.slice(start - terminal.start, start - terminal.start + 32768);
      const next = start + output.length;
      return { output: (start > offset ? '\r\n[部分终端输出已省略]\r\n' : '') + output, offset: next, closed: terminal.closed && next === end };
    }
    if (terminal.closed || terminal.pending) throw terminalError('目标终端当前无法接收输入', 409, 'TERMINAL_NOT_WRITABLE');
    const command = action === 'terminalWrite' ? { type: 'write', data, typed: true } : { type: 'resize', cols, rows };
    if (command.type === 'write' ? typeof data !== 'string' : ![cols, rows].every(value => Number.isSafeInteger(value) && value > 0))
      throw terminalError('终端输入无效', 400, 'INVALID_TERMINAL_INPUT');
    const pending = terminal.pending = Promise.withResolvers();
    terminal.input.write({ ...command, sequence: ++terminal.sequence });
    try { return await bounded(pending.promise, signalFor(terminal, 8_000)); }
    catch (error) {
      if (error.name === 'TimeoutError') {
        void finish(terminal).catch(() => {});
        throw terminalError('终端未确认接收输入，请核对执行结果', 504, 'TERMINAL_INPUT_UNCONFIRMED');
      }
      throw error;
    } finally { terminal.pending = null; }
  };
  const closeMatching = predicate => Promise.allSettled([...terminals.values()].filter(predicate).map(finish));
  return { open, operate, revoke: deviceId => closeMatching(terminal => terminal.deviceId === deviceId), close: () => closeMatching(() => true) };
}
