import { describe, it, expect, vi } from 'vitest';
import { spawnTerminal, waitForProcessWindow, minimizeNewWindow } from './background-window.js';

// Рабочий стол из окон с id: сворачивание отдаёт фокус соседу, как SW_MINIMIZE.
function desk(ids, { active }) {
  const world = { active, minimized: [] };
  const windows = ids.map(id => ({
    id,
    minimize: () => { world.minimized.push(id); if (world.active === id) world.active = 999; },
  }));
  const deps = {
    waitForWindow: async known => windows.find(w => !known.has(w.id)) ?? null,
    getWindow: id => ({ id }),
    activeId: () => world.active,
    focusPrev: vi.fn((id) => { world.active = id; return true; }),
    log: vi.fn(),
  };
  return { world, deps };
}

describe('minimizeNewWindow', () => {
  it('новое окно свёрнуто, отнятый фокус возвращён прежнему', async () => {
    const { world, deps } = desk([10, 20], { active: 20 });
    expect(await minimizeNewWindow(new Set([10]), { ...deps, prevActive: 10 })).toBe(20);
    expect(world.minimized).toEqual([20]);
    expect(world.active).toBe(10);
  });

  it('фокус у человека в другом окне — остаётся там', async () => {
    const { world, deps } = desk([10, 20, 30], { active: 30 });
    await minimizeNewWindow(new Set([10, 30]), { ...deps, prevActive: 10 });
    expect(world.active).toBe(30);
    expect(deps.focusPrev).not.toHaveBeenCalled();
  });

  it('прежнее окно уже спрятано (окно ввода пикера) — фокус ему не отдаётся', async () => {
    const { deps } = desk([10, 20], { active: 20 });
    await minimizeNewWindow(new Set([10]), { ...deps, prevActive: 10, getWindow: () => ({ isVisible: () => false }) });
    expect(deps.focusPrev).not.toHaveBeenCalled();
  });

  it('окно не появилось — null и строка в журнал', async () => {
    const { world, deps } = desk([10], { active: 10 });
    expect(await minimizeNewWindow(new Set([10]), deps)).toBe(null);
    expect(world.minimized).toEqual([]);
    expect(deps.log).toHaveBeenCalledTimes(1);
  });

  it('два вызова внахлёст берут разные окна, чужое не трогается', async () => {
    const { world, deps } = desk([10, 20, 30], { active: 10 });
    const known = new Set([10]);
    const got = await Promise.all([minimizeNewWindow(known, deps), minimizeNewWindow(known, deps)]);
    expect(got).toEqual([20, 30]);
    expect(world.minimized).toEqual([20, 30]);
    // Оба отработали — занятые забыты: hwnd Windows переиспользует.
    expect(await minimizeNewWindow(known, deps)).toBe(20);
  });
});

describe('spawnTerminal', () => {
  const run = (command, cfg) => {
    const unref = vi.fn();
    const spawnProcess = vi.fn(() => ({ pid: 77, unref }));
    const pid = spawnTerminal(spawnProcess, command, ['start'], cfg);
    expect(unref).toHaveBeenCalledTimes(1);
    return { pid, options: spawnProcess.mock.calls[0][2] };
  };

  it('скрытый запуск WezTerm — окно невидимо, pid для поиска', () => {
    expect(run('wezterm-gui.exe', {})).toEqual({ pid: 77, options: { detached: true, stdio: 'ignore', windowsHide: true } });
  });

  it.each([
    ['backgroundHiddenStart: false', 'wezterm-gui.exe', { backgroundHiddenStart: false }],
    ['Windows Terminal', 'wt.exe', {}],
    ['обычный (не скрытый) запуск', 'wezterm-gui.exe', false],
  ])('%s — как раньше, без windowsHide и pid', (_, command, cfg) => {
    expect(run(command, cfg)).toEqual({ pid: undefined, options: { detached: true, stdio: 'ignore' } });
  });
});

describe('waitForProcessWindow', () => {
  const win = (id, processId, title) => ({ id, processId, getTitle: () => title });
  const all = [
    win(1, 5, 'чужое'), win(2, 77, 'wezterm wgl extension probing window'),
    win(3, 77, 'Default IME'), win(4, 77, 'MSCTFIME UI'), win(5, 77, ''), win(6, 77, 'wezterm'),
  ];
  const deps = {
    windowIds: () => all.map(w => w.id),
    getWindow: id => all.find(w => w.id === id),
    pollMs: 1,
  };

  it('окно своего pid, служебные пропущены', async () => {
    expect((await waitForProcessWindow(77, 0, deps)).id).toBe(6);
  });

  it('чужой hwnd спрашивается один раз за ожидание', async () => {
    const getWindow = vi.fn(deps.getWindow);
    expect(await waitForProcessWindow(99, 20, { ...deps, getWindow })).toBe(null);
    expect(getWindow.mock.calls.length).toBe(all.length);
  });
});

describe('minimizeNewWindow: скрытый старт (pid)', () => {
  // Окно процесса: невидимо, пока его не свернули или не развернули.
  function hiddenWin(id, { minimizeShows = true } = {}) {
    const w = {
      id,
      visible: false,
      calls: [],
      isVisible: () => w.visible,
      minimize: () => { w.calls.push('minimize'); if (minimizeShows) w.visible = true; },
      restore: () => { w.calls.push('restore'); w.visible = true; },
    };
    return w;
  }
  const opts = (deps, own, extra = {}) => ({ ...deps, pid: 77, settleMs: 0, recheckMs: [], waitForPid: async () => own, ...extra });

  it('своё окно по pid, чужой новый терминал не трогается', async () => {
    const { world, deps } = desk([10, 20], { active: 10 });
    const own = hiddenWin(50);
    const waitForWindow = vi.fn(deps.waitForWindow);
    expect(await minimizeNewWindow(new Set([10]), opts(deps, own, { waitForWindow }))).toBe(50);
    expect(own.calls).toEqual(['minimize']);
    expect(waitForWindow).not.toHaveBeenCalled();
    expect(world.minimized).toEqual([]);
  });

  it('сворачивается не сразу, а после паузы', async () => {
    vi.useFakeTimers();
    try {
      const { deps } = desk([10], { active: 10 });
      const own = hiddenWin(50);
      const done = minimizeNewWindow(new Set([10]), opts(deps, own, { settleMs: 300 }));
      await vi.advanceTimersByTimeAsync(299);
      expect(own.calls).toEqual([]);
      await vi.advanceTimersByTimeAsync(1);
      expect(await done).toBe(50);
      expect(own.calls).toEqual(['minimize']);
    } finally {
      vi.useRealTimers();
    }
  });

  it('по pid не нашлось — прежний поиск нового терминала', async () => {
    const { world, deps } = desk([10, 20], { active: 10 });
    expect(await minimizeNewWindow(new Set([10]), opts(deps, null))).toBe(20);
    expect(world.minimized).toEqual([20]);
  });

  it('окно процесса появилось во время прежнего поиска — берётся оно', async () => {
    const { world, deps } = desk([10, 20], { active: 10 });
    const own = hiddenWin(50);
    const waitForPid = vi.fn().mockResolvedValueOnce(null).mockResolvedValueOnce(own);
    expect(await minimizeNewWindow(new Set([10]), opts(deps, own, { waitForPid }))).toBe(50);
    expect(own.visible).toBe(true);
    expect(world.minimized).toEqual([]);
  });

  it('minimize окно не показал — разворачивается: невидимой сессии не остаётся', async () => {
    const { deps } = desk([10], { active: 10 });
    const own = hiddenWin(50, { minimizeShows: false });
    await minimizeNewWindow(new Set([10]), opts(deps, own));
    expect(own.visible).toBe(true);
    expect(own.calls.at(-1)).toBe('restore');
  });

  it('WezTerm спрятал окно уже после minimize — повторная проверка сворачивает снова', async () => {
    vi.useFakeTimers();
    try {
      const { deps } = desk([10], { active: 10 });
      const own = hiddenWin(50);
      const done = minimizeNewWindow(new Set([10]), opts(deps, own, { recheckMs: [1000] }));
      await vi.advanceTimersByTimeAsync(0);
      await done;
      own.visible = false;
      await vi.advanceTimersByTimeAsync(1000);
      expect(own.visible).toBe(true);
      expect(own.calls).toEqual(['minimize', 'minimize']);
    } finally {
      vi.useRealTimers();
    }
  });

  it('исключение по дороге — окно процесса всё равно показано', async () => {
    const { deps } = desk([10], { active: 10 });
    const own = hiddenWin(50);
    const activeId = () => { throw new Error('boom'); };
    await expect(minimizeNewWindow(new Set([10]), opts(deps, own, { activeId }))).rejects.toThrow('boom');
    expect(own.visible).toBe(true);
  });
});
