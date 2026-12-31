// Проводка чистки старых слотов в тике демона: ошибка здесь — потерянные места
// окон, поэтому проверяется по файлу состояния после настоящего тика.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const world = vi.hoisted(() => ({ statePath: '', windows: [], index: {}, active: 0 }));

vi.mock('../config.js', () => ({
  getConfig: () => ({
    claudeWt: { enabled: true, statePath: world.statePath, interval: 1000, desktop: false, snapshots: { enabled: false } },
  }),
}));
vi.mock('../windows.js', () => ({
  getVisibleWindowIds: () => world.windows.map((w) => w.id),
  getWindowById: (id) => world.windows.find((w) => w.id === id),
  getActiveWindowId: () => world.active,
  focusWindowById: () => false,
  getLastInputAt: () => null,
  getWindows: () => world.windows,
}));
vi.mock('../placement.js', () => ({ placeWindowByConfig: async () => ({}) }));
vi.mock('../monitors.js', () => ({ getWindowsMonitors: () => [], getMons: () => [] }));
vi.mock('./sessions.js', async (importOriginal) => ({
  ...(await importOriginal()),
  loadSessionIndexAndRowsFor: () => ({ index: world.index, rows: {} }),
}));

const { startClaudeWt, stopClaudeWt } = await import('./index.js');

const DAY = 24 * 3600;
const START = Date.UTC(2026, 11, 26);
const NOW = START / 1000;
const bounds = { x: 0, y: 0, width: 800, height: 600 };
const slot = (title, lastSeen) => ({
  titles: [title], cwd: '/p', bounds, desktop: null, focusedAt: 0, unreadAt: 0, lastSeen,
});
const win = (id, title, rect = bounds) => ({
  id, path: 'C:/x/WindowsTerminal.exe', processId: id, rect, getTitle: () => title,
  getBounds() { return this.rect; },
});
const MINIMIZED = { x: -32000, y: -32000, width: 160, height: 28 };

let dir;
const saved = () => JSON.parse(fs.readFileSync(world.statePath, 'utf8'));
const ids = () => Object.keys(saved().slots).sort();
const tick = () => vi.advanceTimersByTimeAsync(1000);

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-wt-prune-'));
  world.statePath = path.join(dir, 'state.json');
  fs.writeFileSync(world.statePath, JSON.stringify({
    version: 1,
    slots: {
      fresh: slot('fresh', NOW - 60),
      closed: slot('closed', NOW - 30 * DAY),
      mini: slot('mini', NOW - 30 * DAY),
      renamed: slot('old-name', NOW - 30 * DAY),
      layout: slot('layout', NOW - 30 * DAY),
    },
    marks: {},
    lastLayout: ['layout'],
    updated: NOW - 60,
  }));
  world.windows = [win(1, '✳ mini', MINIMIZED), win(2, 'new-name')];
  world.index = { 'new-name': { id: 'renamed', cwd: '/p' } };
  world.active = 0;
  vi.useFakeTimers({ now: START });
  vi.spyOn(console, 'log').mockImplementation(() => {});
});

afterEach(() => {
  stopClaudeWt();
  vi.useRealTimers();
  vi.restoreAllMocks();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('чистка старых слотов в демоне', () => {
  it('первый тик убирает только закрытую: свёрнутое, переименованное и lastLayout остаются', async () => {
    const original = fs.readFileSync(world.statePath, 'utf8');
    startClaudeWt({ skipCrashCheck: true });
    await tick();
    expect(ids()).toEqual(['fresh', 'layout', 'mini', 'renamed']);
    expect(fs.readFileSync(`${world.statePath}.before-prune`, 'utf8')).toBe(original);
  });

  it('следующая чистка — только через сутки', async () => {
    startClaudeWt({ skipCrashCheck: true });
    await tick();
    world.windows = [];
    await tick();
    await tick();
    expect(ids()).toContain('mini');
    vi.setSystemTime(Date.now() + DAY * 1000);
    await tick();
    // Окна закрыты, lastSeen у них не обновлялся — слоты уходят.
    expect(ids()).toEqual(['fresh']);
  });
});

describe('запись состояния демоном', () => {
  // Каждый тик ставит свой `updated`, поэтому новое значение в файле — новая запись.
  const writesOver = async (ticks) => {
    const seen = new Set([saved().updated]);
    for (let i = 0; i < ticks; i++) {
      await tick();
      seen.add(saved().updated);
    }
    return seen.size - 1;
  };
  const settle = async () => {
    world.windows = [win(1, 'fresh')];
    startClaudeWt({ skipCrashCheck: true });
    for (let i = 0; i < 5; i++) await tick();
  };

  it('минута тиков без изменений окон — не больше двух записей', async () => {
    await settle();
    expect(await writesOver(60)).toBeLessThanOrEqual(2);
  });

  it('отставание lastSeen на диске — не больше минуты', async () => {
    await settle();
    for (let i = 0; i < 150; i++) await tick();
    expect(Date.now() / 1000 - saved().slots.fresh.lastSeen).toBeLessThanOrEqual(60);
  });

  it('смена места пишется тем же тиком', async () => {
    await settle();
    const moved = { x: 100, y: 50, width: 800, height: 600 };
    // Объект окна демон держит по hwnd: двигается он сам, а не замена.
    world.windows[0].rect = moved;
    await tick();
    expect(saved().slots.fresh.bounds).toEqual(moved);
  });

  it('фокус пишется тем же тиком', async () => {
    await settle();
    world.active = 1;
    await tick();
    expect(saved().slots.fresh.focusedAt).toBe(Date.now() / 1000);
  });
});
