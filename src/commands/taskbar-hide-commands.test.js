import { describe, it, expect, vi, beforeEach } from 'vitest';
import { taskbarHideCommands, backgroundMarks } from './taskbar-hide-commands.js';

const S1 = 'aaaaaaaa-0000-4000-8000-000000000001';

describe('taskbarHideCommands', () => {
  let store;
  let service;
  let logs;
  let cmds;

  beforeEach(() => {
    store = { set: vi.fn() };
    service = {
      tick: vi.fn(),
      setSet: vi.fn(() => 3),
      statusOf: vi.fn(() => ({ applied: true })),
      showAll: vi.fn(() => 2),
      release: vi.fn(() => 5),
      startedAt: 1000,
      isReleased: vi.fn(() => false),
      minimize: vi.fn(() => true),
    };
    logs = [];
    cmds = taskbarHideCommands({ store, service, log: (m, level = 'info') => logs.push(`${level}: ${m}`) });
  });

  it('claude-taskbar-hide отдаёт набор службе и возвращает count', async () => {
    const body = { sessions: [S1] };
    expect(await cmds['claude-taskbar-hide'](body)).toEqual({ ok: true, count: 3 });
    expect(service.setSet).toHaveBeenCalledWith(body);
  });

  it('claude-taskbar-hide пишет в журнал только при смене count', async () => {
    await cmds['claude-taskbar-hide']({});
    await cmds['claude-taskbar-hide']({});
    expect(logs).toEqual(['info: claude-wt taskbar hide: 3 session(s)']);
    service.setSet.mockReturnValue(1);
    await cmds['claude-taskbar-hide']({});
    expect(logs).toHaveLength(2);
  });

  it('claude-window-taskbar: не UUID — bad id', async () => {
    expect(await cmds['claude-window-taskbar']({ id: 'x', taskbar: 'hide' })).toEqual({ ok: false, reason: 'bad id' });
    expect(store.set).not.toHaveBeenCalled();
  });

  it('claude-window-taskbar: чужое значение — отказ', async () => {
    expect(await cmds['claude-window-taskbar']({ id: S1, taskbar: 'maybe' }))
      .toEqual({ ok: false, reason: 'need hide, show, background or null' });
    expect(store.set).not.toHaveBeenCalled();
  });

  it('claude-window-taskbar: пишет хранилище, тикает, отдаёт statusOf', async () => {
    const res = await cmds['claude-window-taskbar']({ id: S1, taskbar: 'hide' });
    expect(res).toEqual({ ok: true, id: S1, taskbar: 'hide', applied: true });
    expect(store.set).toHaveBeenCalledWith(S1, 'hide');
    expect(service.tick).toHaveBeenCalledTimes(1);
    await cmds['claude-window-taskbar']({ id: S1, taskbar: null });
    expect(store.set).toHaveBeenLastCalledWith(S1, null);
  });

  it('claude-window-taskbar background: сохраняет отметку и сворачивает окно', async () => {
    const res = await cmds['claude-window-taskbar']({ id: S1, taskbar: 'background' });
    expect(res).toEqual({ ok: true, id: S1, taskbar: 'background', applied: true });
    expect(store.set).toHaveBeenCalledWith(S1, 'background');
    expect(service.minimize).toHaveBeenCalledWith(S1);
  });

  it('claude-window-taskbar background без окна: отметка сохранена, applied: false', async () => {
    service.minimize.mockReturnValue(false);
    service.statusOf.mockReturnValue({ applied: false, reason: 'no window' });
    const res = await cmds['claude-window-taskbar']({ id: S1, taskbar: 'background' });
    expect(res).toEqual({ ok: true, id: S1, taskbar: 'background', applied: false, reason: 'no window' });
    expect(store.set).toHaveBeenCalledWith(S1, 'background');
  });

  it('claude-window-taskbar hide окно не сворачивает', async () => {
    await cmds['claude-window-taskbar']({ id: S1, taskbar: 'hide' });
    expect(service.minimize).not.toHaveBeenCalled();
  });

  it('claude-taskbar-show-all возвращает shown', async () => {
    expect(await cmds['claude-taskbar-show-all']({})).toEqual({ ok: true, shown: 2 });
  });

  it('claude-taskbar-release зовёт release, а не showAll: отметки целы', async () => {
    expect(await cmds['claude-taskbar-release']({ startedAt: 1000 })).toEqual({ ok: true, shown: 5 });
    expect(await cmds['claude-taskbar-release']('{"startedAt":2000}'), 'строкой тоже').toEqual({ ok: true, shown: 5 });
    expect(service.showAll).not.toHaveBeenCalled();
  });

  it('claude-taskbar-release без числового startedAt — отказ', async () => {
    for (const body of [{}, '', { startedAt: null }, { startedAt: '1000' }, { startedAt: Infinity }, '{"startedAt":"x"}']) {
      expect(await cmds['claude-taskbar-release'](body), JSON.stringify(body))
        .toEqual({ ok: false, reason: 'need startedAt' });
    }
    expect(service.release).not.toHaveBeenCalled();
  });

  it('claude-taskbar-release от CLI старше службы — отказ', async () => {
    // Трей не дождался release, человек поднял службу заново, и запоздалый
    // POST старого CLI выключил бы прятание у свежей службы.
    expect(await cmds['claude-taskbar-release']({ startedAt: 999 }))
      .toEqual({ ok: false, reason: 'stale release: service started after the request' });
    expect(service.release).not.toHaveBeenCalled();
  });

  it('awaits mail cleanup for a valid release before responding, and reports failures without losing buttons', async () => {
    let failCleanup;
    const cleared = new Promise((_resolve, reject) => { failCleanup = reject; });
    const stop = vi.fn(() => cleared);
    const release = taskbarHideCommands({
      store, service, bellMail: { stop }, log: (message, level) => logs.push(`${level}: ${message}`),
    })['claude-taskbar-release'];
    await release({ startedAt: 999 });
    expect(stop).not.toHaveBeenCalled();
    const replied = vi.fn();
    const done = release({ startedAt: 1000 }).then(replied);
    await vi.waitFor(() => expect(stop).toHaveBeenCalledOnce());
    expect(replied).not.toHaveBeenCalled();
    failCleanup(new Error('cannot unlink'));
    await done;
    expect(service.release).toHaveBeenCalledOnce();
    expect(replied).toHaveBeenCalledWith(expect.objectContaining({ ok: false, httpStatus: 500, error: expect.stringContaining('cannot unlink') }));
    expect(logs).toContainEqual(expect.stringMatching(/^error: .*cannot unlink/));
  });
});

describe('backgroundMarks', () => {
  it('отметка с именем, привязка окна с тиком, снятие; без хранилища — null', () => {
    const store = { get: vi.fn(() => ({ mode: 'background' })), set: vi.fn(), patch: vi.fn() };
    const service = { tick: vi.fn() };
    const marks = backgroundMarks({ store, service });
    expect(marks.isBackground(S1)).toBe(true);
    const handle = marks.markBackground(S1, 'task-a');
    expect(store.set).toHaveBeenLastCalledWith(S1, 'background');
    expect(store.patch).toHaveBeenLastCalledWith(S1, { name: 'task-a' });
    handle.attach(33);
    expect(store.patch).toHaveBeenLastCalledWith(S1, { hwnd: 33 });
    expect(service.tick).toHaveBeenCalled();
    handle.drop();
    expect(store.set).toHaveBeenLastCalledWith(S1, null);
    marks.markBackground(S1, 'task-a', { inbox: true });
    expect(store.patch).toHaveBeenLastCalledWith(S1, { name: 'task-a', inbox: true });
    expect(backgroundMarks(null)).toBe(null);
  });
});
