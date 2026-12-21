import { describe, it, expect, vi } from 'vitest';
import { minimizeNewWindow } from './background-window.js';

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
