import { EventEmitter } from 'node:events';
import { expect, it, vi } from 'vitest';
import { registerServiceShutdown } from './shutdown.js';

it('waits for queued cleanup on the first signal', async () => {
  const proc = new EventEmitter();
  proc.exit = vi.fn();
  let finishCleanup;
  const cleared = new Promise(resolve => { finishCleanup = resolve; });
  const stop = vi.fn(() => cleared);
  registerServiceShutdown({ stop, log: vi.fn(), proc });
  proc.emit('SIGTERM');
  expect(stop).toHaveBeenCalledTimes(1);
  expect(proc.exit).not.toHaveBeenCalled();
  finishCleanup();
  await vi.waitFor(() => expect(proc.exit).toHaveBeenCalledExactlyOnceWith(0));
});

it('reports cleanup failure and exits with a nonzero status', async () => {
  const proc = new EventEmitter();
  proc.exit = vi.fn();
  const log = vi.fn();
  registerServiceShutdown({ stop: async () => { throw new Error('stale file'); }, log, proc });
  proc.emit('SIGINT');
  await vi.waitFor(() => expect(proc.exit).toHaveBeenCalledExactlyOnceWith(1));
  expect(log).toHaveBeenCalledWith(expect.stringContaining('stale file'), 'error');
});

it.each(['timeout', 'second signal'])('forces exit on %s while cleanup hangs', async mode => {
  const proc = new EventEmitter();
  proc.exit = vi.fn();
  registerServiceShutdown({ stop: () => new Promise(() => {}), proc, log: vi.fn(), graceMs: mode === 'timeout' ? 5 : 5000 });
  proc.emit('SIGTERM');
  if (mode === 'second signal') proc.emit('SIGINT');
  await vi.waitFor(() => expect(proc.exit).toHaveBeenCalledExactlyOnceWith(1));
});
