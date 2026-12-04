// src/claude-wt/dock/nav-integration.test.js
/**
 * Ряд группы head на доске: настоящие доска (slots.js), меню (answers.js) и
 * нажатие слота (`claude-dock-press`, build.js) вместе. Ошибки тут сидят на
 * стыке: версии кадров, сброс ряда при переходе меню, закрытие меню нажатием.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createDock } from './slots.js';
import { createAnswers } from './answers.js';
import { normalizeDockMenu } from './menu.js';
import { buildCommandMap } from '../../commands/build.js';

// head ─┬─ co-x ── ex1        top2 — сессия без группы
//       └─ side
const SESSIONS = [
  { id: 'head', title: 'head', windowId: 1, lastActivity: 100 },
  { id: 'co-x', title: 'co-x', windowId: 2, lastActivity: 10, headId: 'head' },
  { id: 'ex1', title: 'ex1', windowId: 3, lastActivity: 30, headId: 'co-x' },
  { id: 'top2', title: 'top2', windowId: 4, lastActivity: 50 },
  { id: 'side', title: 'side', windowId: 5, lastActivity: 20, headId: 'head' },
].map((s) => ({ open: true, agentState: 'idle', ...s }));

function setup({ interval = 3 } = {}) {
  const world = { time: 10_000, timers: [] };
  const reads = { dock: 0 };
  const winMan = {
    claudeWtSessions: vi.fn((opts = {}) => {
      // Чтение доски — без `oneOff` и без `brief`; меню и подъём окна читают сами.
      if (!opts.oneOff && !opts.brief) reads.dock += 1;
      return { ok: true, sessions: SESSIONS };
    }),
    getActiveWindowId: vi.fn(() => 99),
    getWindowById: vi.fn((hwnd) => (hwnd >= 1 && hwnd <= 5 ? { id: hwnd } : null)),
    focusTerminalWindow: vi.fn().mockResolvedValue(true),
    claudeWtWindowChoices: vi.fn(() => null),
    getClaudeWtConfig: vi.fn(() => ({ dockMenu: normalizeDockMenu({ timeoutMs: 10_000 }) })),
  };
  const log = vi.fn();
  const dock = createDock({
    winMan, log, now: () => world.time,
    config: { streamdock: { enabled: true, slots: 4, interval } },
    childIds: () => new Set(['co-x', 'ex1', 'side']),
  });
  const setTimer = vi.fn((fn, ms) => {
    const t = { fn, at: world.time + ms, cleared: false, unref: vi.fn() };
    world.timers.push(t);
    return t;
  });
  const clearTimer = vi.fn((t) => { if (t) t.cleared = true; });
  const onChange = vi.fn();
  let n = 0;
  const answers = createAnswers({
    winMan, wezterm: { list: vi.fn(), getText: vi.fn(), send: vi.fn() }, log, dock,
    now: () => world.time, randomId: () => `a${++n}`, defer: (fn) => fn(),
    openers: {}, findZedExe: () => '', setTimer, clearTimer, onChange,
  });
  const map = buildCommandMap({
    winMan, config: { base: 'x' }, log, notify: vi.fn(), dock, answers,
    haExport: { slots: () => [], slotOff: vi.fn(), refresh: vi.fn() },
  });
  const press = (slot, v) => {
    // Ограничитель нажатий — раз в секунду на слот: живой палец, не тест.
    vi.setSystemTime(Date.now() + 2000);
    return map['claude-dock-press']({ slot, v });
  };
  const raised = () => winMan.focusTerminalWindow.mock.calls.at(-1)?.[0];
  const ids = (frame) => [1, 2, 3, 4].map((i) => dock.resolveAt(i, frame.version)?.id ?? null);
  const tick = (ms) => {
    world.time += ms;
    for (const t of world.timers) {
      if (!t.cleared && !t.fired && t.at <= world.time) {
        t.fired = true;
        t.fn();
      }
    }
  };
  return { world, reads, winMan, dock, answers, press, raised, ids, tick, onChange };
}

describe('ряд группы head при меню «ещё»', () => {
  beforeEach(() => vi.useFakeTimers({ toFake: ['Date'] }));
  afterEach(() => vi.useRealTimers());

  it('long-press на head — сразу ряд его потомков, coord первым, без чтения сети и без ожидания интервала', () => {
    const { dock, answers, ids, reads } = setup();
    const top = dock.frame();
    expect(ids(top)).toEqual(['head', 'top2', null, null]);
    expect(reads.dock).toBe(1);

    expect(answers.more({ slot: 1, version: top.version }).status).toBe(200);
    const nav = dock.frame();
    expect(nav.version).not.toBe(top.version);
    expect(ids(nav)).toEqual(['co-x', 'ex1', 'side', null]);
    // Ряд собран из последнего чтения: дамп доска не перечитывала.
    expect(reads.dock).toBe(1);
  });

  it('нажатие клавиши ряда группы поднимает её сессию и закрывает меню; дальше — обычный ряд', async () => {
    const { dock, answers, press, raised, ids, onChange } = setup();
    const top = dock.frame();
    answers.more({ slot: 1, version: top.version });
    const nav = dock.frame();
    expect(answers.frame().mode).toBe('menu');

    expect(await press(1, nav.version)).toEqual({ pressed: true });
    expect(raised()).toBe(2); // co-x
    expect(answers.frame().mode).toBeUndefined();
    expect(onChange).toHaveBeenCalled();

    const back = dock.frame();
    expect(back.version).not.toBe(nav.version);
    expect(ids(back)).toEqual(['head', 'top2', null, null]);
    expect(await press(2, back.version)).toEqual({ pressed: true });
    expect(raised()).toBe(4); // top2
  });

  it('нажатие по версии другого ряда — 409 в обе стороны, окно не поднимается', async () => {
    const { dock, answers, press, winMan } = setup();
    const top = dock.frame();
    answers.more({ slot: 1, version: top.version });
    const nav = dock.frame();

    // Меню открыто, плагин ещё рисует обычный ряд: верхнеуровневая не поднимется.
    expect(await press(2, top.version)).toMatchObject({ httpStatus: 409 });
    // Long-press по старому кадру — тоже 409.
    expect(answers.more({ slot: 2, version: top.version }).status).toBe(409);

    answers.more(); // вторая «ещё» — меню закрыто
    dock.frame();
    expect(await press(1, nav.version)).toMatchObject({ httpStatus: 409 });
    expect(winMan.focusTerminalWindow).not.toHaveBeenCalled();
  });

  it('long-press в ряду группы — меню этого ребёнка и ряд всей группы его корня', () => {
    const { dock, answers, ids } = setup();
    answers.more({ slot: 1, version: dock.frame().version });
    const nav = dock.frame();
    expect(ids(nav)[0]).toBe('co-x');

    expect(answers.more({ slot: 1, version: nav.version }).status).toBe(200);
    const child = dock.frame();
    expect(child.version).not.toBe(nav.version);
    // Корень первым («к head»), coord, остальные; сама co-x — на своём месте.
    expect(ids(child)).toEqual(['head', 'co-x', 'ex1', 'side']);
  });

  it('закрытие меню по таймауту сразу возвращает обычный ряд с новой версией, без перечитывания', () => {
    // Интервал доски длиннее таймаута меню: новый ряд — от перехода меню, а не
    // от истёкшего срока снимка.
    const { dock, answers, ids, tick, onChange, reads } = setup({ interval: 60 });
    const top = dock.frame();
    answers.more({ slot: 1, version: top.version });
    const nav = dock.frame();

    tick(10_000);
    expect(answers.frame().mode).toBeUndefined();
    expect(onChange).toHaveBeenCalled();
    const back = dock.frame();
    expect(back.version).not.toBe(nav.version);
    expect(ids(back)).toEqual(['head', 'top2', null, null]);
    expect(reads.dock).toBe(1);
  });

  it('открытие и закрытие второй «ещё» — новый ряд сразу, без ожидания интервала', () => {
    const { dock, answers, ids, reads } = setup({ interval: 60 });
    const top = dock.frame();
    answers.more({ slot: 1, version: top.version });
    expect(ids(dock.frame())).toEqual(['co-x', 'ex1', 'side', null]);
    answers.more();
    expect(ids(dock.frame())).toEqual(['head', 'top2', null, null]);
    expect(reads.dock).toBe(1);
  });

  it('меню на сессии без группы — средний ряд и его версия не меняются', async () => {
    const { dock, answers, press, raised } = setup();
    const top = dock.frame();
    answers.more({ slot: 2, version: top.version });
    expect(answers.frame().mode).toBe('menu');
    expect(dock.frame().version).toBe(top.version);
    // Нажатие по обычному ряду работает и меню не трогает.
    expect(await press(1, top.version)).toEqual({ pressed: true });
    expect(raised()).toBe(1);
    expect(answers.frame().mode).toBe('menu');
  });

  it('повторное открытие меню той же сессии — новая версия ряда группы', () => {
    const { dock, answers } = setup();
    const top = dock.frame();
    answers.more({ slot: 1, version: top.version });
    const first = dock.frame();
    answers.more();
    answers.more({ slot: 1, version: dock.frame().version });
    expect(dock.frame().version).not.toBe(first.version);
  });
});
