import { describe, it, expect, vi } from 'vitest';
import { inboxCommands } from './inbox-commands.js';
import { createRouter } from './router.js';

function fakeInboxes() {
  return {
    pause: vi.fn((minutes) => ({ paused: true, until: minutes === null ? null : 600000 })),
    resume: vi.fn(() => ({ paused: false, until: null })),
    pauseState: vi.fn(() => ({ paused: false, until: null })),
  };
}

describe('inboxCommands', () => {
  it('inbox-pause передаёт минуты и отвечает состоянием', async () => {
    const inboxes = fakeInboxes();
    const cmds = inboxCommands({ inboxes });
    expect(await cmds['inbox-pause']({ minutes: 10 })).toEqual({ paused: true, until: 600000 });
    expect(inboxes.pause).toHaveBeenCalledWith(10);
    await cmds['inbox-pause']({});
    expect(inboxes.pause).toHaveBeenLastCalledWith(null);
    await cmds['inbox-pause']('45');
    expect(inboxes.pause).toHaveBeenLastCalledWith(45);
  });

  it('плохие минуты — 400, пауза не ставится', async () => {
    const inboxes = fakeInboxes();
    const cmds = inboxCommands({ inboxes });
    expect(await cmds['inbox-pause']({ minutes: -1 })).toEqual({ httpStatus: 400, error: 'minutes must be a positive number up to 10080' });
    expect(inboxes.pause).not.toHaveBeenCalled();
  });

  it('resume и status отвечают состоянием', async () => {
    const inboxes = fakeInboxes();
    const cmds = inboxCommands({ inboxes });
    expect(await cmds['inbox-resume']()).toEqual({ paused: false, until: null });
    expect(inboxes.resume).toHaveBeenCalledTimes(1);
    expect(await cmds['inbox-status']()).toEqual({ paused: false, until: null });
    expect(inboxes.pauseState).toHaveBeenCalledTimes(1);
  });

  it('через роутер отказ доходит с httpStatus, успех — состоянием', async () => {
    const router = createRouter(inboxCommands({ inboxes: fakeInboxes() }));
    expect(await router.dispatch('inbox-pause', { minutes: 'x' }))
      .toEqual({ ok: true, result: { httpStatus: 400, error: 'minutes must be a positive number up to 10080' } });
    expect(await router.dispatch('inbox-status', {})).toEqual({ ok: true, result: { paused: false, until: null } });
  });
});
