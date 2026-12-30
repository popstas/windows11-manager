import { describe, it, expect, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startTaskbarState } from './taskbar.js';
import { snoozedUntil } from '../claude-wt/snooze-wakes.js';

const WEZ = 'C:\\Program Files\\WezTerm\\wezterm-gui.exe';
const WT = 'C:\\Program Files\\WindowsApps\\Microsoft.WindowsTerminal\\WindowsTerminal.exe';

function setup({
  taskbarHideStore, windows = [], agents = {}, control = true, bellQuiet, children = new Set(),
  wakesFile, autoExtendFile, now = 0, onWakesChange, onAutoExtendChange,
} = {}) {
  const calls = [];
  const logs = [];
  const world = { windows, agents, seen: {}, updated: {}, shell: {}, quiet: {}, unread: {}, loud: {}, foreground: 0, now, muted: false };
  const timers = [];
  const cleared = [];
  const childIds = vi.fn(() => children);
  const winMan = {
    hasTaskbarControl: () => control,
    getVisibleWindowIds: vi.fn(() => world.windows.map(w => w.id)),
    getWindowById: vi.fn(id => {
      const w = world.windows.find(x => x.id === id);
      return w ? { path: w.path, getTitle: () => w.title } : null;
    }),
    claudeWtWindowAgents: vi.fn(list => list
      .filter(w => world.agents[w.id] !== undefined)
      .map(w => ({
        id: w.id, sessionId: `s${w.id}`, agentState: world.agents[w.id],
        agentSeen: Boolean(world.seen?.[w.id]), agentUpdated: world.updated?.[w.id] ?? 1,
        shell: Boolean(world.shell?.[w.id]),
        agentQuiet: Boolean(world.quiet?.[w.id]), agentUnread: Boolean(world.unread?.[w.id]),
        agentLoudUnseen: Boolean(world.loud?.[w.id]),
      }))),
    getActiveWindowId: vi.fn(() => world.foreground ?? 0),
    setTaskbarProgress: vi.fn((id, state, value) => calls.push(['progress', id, state, value])),
    flashWindow: vi.fn((id, on) => calls.push(['flash', id, on])),
  };
  const svc = startTaskbarState({
    taskbarHideStore,
    winMan,
    log: (m, level = 'info') => logs.push(`${level}: ${m}`),
    setIntervalFn: (fn, ms) => { timers.push({ fn, ms }); return timers.length; },
    clearIntervalFn: t => cleared.push(t),
    nowSec: () => world.now,
    childIds,
    childrenMuted: () => world.muted,
    ...(bellQuiet ? { bellQuiet } : {}),
    ...(wakesFile ? { wakesFile } : {}),
    ...(autoExtendFile ? { autoExtendFile } : {}),
    ...(onWakesChange ? { onWakesChange } : {}),
    ...(onAutoExtendChange ? { onAutoExtendChange } : {}),
  });
  return { svc, calls, logs, winMan, world, timers, cleared, childIds };
}

describe('startTaskbarState', () => {
  it('на старте снимает закраску со всех окон WezTerm, окна wt не трогает', () => {
    // Трей гасит службу через kill: прежний процесс сбросить ничего не успел.
    const { calls } = setup({ windows: [
      { id: 1, path: WEZ, title: 'a' },
      { id: 2, path: WT, title: 'b' },
    ] });
    expect(calls).toEqual([['progress', 1, 0, 0], ['flash', 1, false]]);
  });

  it('без окон WezTerm в сеть не ходит', () => {
    const { svc, winMan } = setup({ windows: [{ id: 2, path: WT, title: 'b' }] });
    svc.tick();
    expect(winMan.claudeWtWindowAgents).not.toHaveBeenCalled();
  });

  it('работа — зелёная полоса, вопрос — жёлтая и мигание, ответ — мигание остаётся без полосы', () => {
    const { svc, calls, world } = setup({ windows: [{ id: 1, path: WEZ, title: 'a' }], agents: { 1: 'active' } });
    calls.length = 0;
    svc.tick();
    expect(calls).toEqual([['progress', 1, 2, 100]]);
    world.agents[1] = 'question';
    calls.length = 0;
    svc.tick();
    expect(calls).toEqual([['progress', 1, 8, 22], ['flash', 1, true]]);
    calls.length = 0;
    svc.tick();
    expect(calls).toEqual([]);
    world.agents[1] = 'review';
    svc.tick();
    // Мигание с вопроса не перезапускается: Windows держит его до фокуса.
    expect(calls).toEqual([['progress', 1, 0, 0]]);
  });

  it('конец хода мигает один раз на переход, а не на каждом тике', () => {
    // Повторный FlashWindowEx перезапустил бы мигание и вернул оранжевый окну,
    // которое человек только что смотрел, — до того как focusedAt доедет.
    const { svc, winMan, world } = setup({ windows: [{ id: 1, path: WEZ, title: 'a' }], agents: { 1: 'active' } });
    svc.tick();
    winMan.flashWindow.mockClear();
    world.agents[1] = 'review';
    svc.tick();
    svc.tick();
    svc.tick();
    expect(winMan.flashWindow.mock.calls).toEqual([[1, true]]);
  });

  it('переход review → idle (уведомление о простое) мигание не гасит', () => {
    // Хук переводит сессию в idle через минуту после конца хода, хотя окно
    // никто не смотрел; оранжевый должен держаться до фокуса, как в wt.
    const { svc, calls, world } = setup({ windows: [{ id: 1, path: WEZ, title: 'a' }], agents: { 1: 'review' } });
    svc.tick();
    world.agents[1] = 'idle';
    calls.length = 0;
    svc.tick();
    svc.tick();
    expect(calls).toEqual([]);
    world.agents[1] = 'active';
    svc.tick();
    expect(calls).toEqual([['progress', 1, 2, 100], ['flash', 1, false]]);
  });

  it('простой без мигания до него ничего не зажигает', () => {
    const { svc, calls } = setup({ windows: [{ id: 1, path: WEZ, title: 'a' }], agents: { 1: 'idle' } });
    calls.length = 0;
    svc.tick();
    expect(calls).toEqual([]);
  });

  it('просмотренный конец хода гасит мигание и не зажигает его снова', () => {
    const { svc, calls, world } = setup({ windows: [{ id: 1, path: WEZ, title: 'a' }], agents: { 1: 'review' } });
    calls.length = 0;
    svc.tick();
    expect(calls).toEqual([['progress', 1, 0, 0], ['flash', 1, true]]);
    world.seen[1] = true;
    calls.length = 0;
    svc.tick();
    svc.tick();
    expect(calls).toEqual([['progress', 1, 0, 0], ['flash', 1, false]]);
  });

  it('после перезапуска службы мигает только непросмотренный конец хода', () => {
    const { svc, calls } = (() => {
      const s = setup({ windows: [{ id: 1, path: WEZ, title: 'a' }, { id: 2, path: WEZ, title: 'b' }],
        agents: { 1: 'review', 2: 'review' } });
      s.world.seen[2] = true;
      return s;
    })();
    calls.length = 0;
    svc.tick();
    expect(calls).toEqual([['progress', 1, 0, 0], ['flash', 1, true]]);
  });

  it('путь к exe читается один раз на hwnd', () => {
    const { svc, winMan } = setup({ windows: [{ id: 1, path: WEZ, title: 'a' }], agents: { 1: 'active' } });
    svc.tick();
    svc.tick();
    expect(winMan.getWindowById).toHaveBeenCalledTimes(1);
  });

  it('stop() снимает то, что закрашено', () => {
    const { svc, calls } = setup({ windows: [{ id: 1, path: WEZ, title: 'a' }], agents: { 1: 'question' } });
    svc.tick();
    calls.length = 0;
    svc.stop();
    expect(calls).toEqual([['progress', 1, 0, 0], ['flash', 1, false]]);
  });

  it('аддон без новых функций — одно предупреждение и ни одного вызова', () => {
    const { svc, calls, logs } = setup({ windows: [{ id: 1, path: WEZ, title: 'a' }], control: false });
    svc.tick();
    expect(calls).toEqual([]);
    expect(logs.filter(l => l.startsWith('warn:'))).toHaveLength(1);
  });

  it('повторяющаяся ошибка пишется в журнал один раз', () => {
    const { svc, winMan, logs } = setup({ windows: [{ id: 1, path: WEZ, title: 'a' }] });
    winMan.claudeWtWindowAgents.mockImplementation(() => { throw new Error('V: недоступен'); });
    svc.tick();
    svc.tick();
    expect(logs.filter(l => l.includes('V: недоступен'))).toHaveLength(1);
  });

  it('окно, которое и так впереди, не зажигается', () => {
    const { svc, winMan, logs, world } = setup({ windows: [{ id: 1, path: WEZ, title: 'a' }], agents: { 1: 'active' } });
    svc.tick();
    winMan.flashWindow.mockClear();
    world.foreground = 1;
    world.agents[1] = 'review';
    svc.tick();
    expect(winMan.flashWindow).not.toHaveBeenCalled();
    expect(logs.at(-1)).toMatch(/flash skip \(foreground\)/);
    // И потом, когда человек уйдёт с окна, — тоже: он его видел.
    world.foreground = 2;
    svc.tick();
    expect(winMan.flashWindow).not.toHaveBeenCalled();
  });

  it('dismiss гасит подсветку сразу, без ожидания тика, и держит её погашенной', () => {
    const { svc, winMan, world } = setup({ windows: [{ id: 1, path: WEZ, title: 'a' }], agents: { 1: 'review' } });
    world.updated[1] = 1;
    svc.tick();
    winMan.flashWindow.mockClear();
    svc.dismiss('s1');
    expect(winMan.flashWindow.mock.calls).toEqual([[1, false]]);
    svc.tick();
    svc.tick();
    expect(winMan.flashWindow.mock.calls).toEqual([[1, false]]);
  });

  it('dismiss гасит и сессию в idle (Shift+клик через минуту после конца хода)', () => {
    // Так и было у Стаса 16.11: ход закончился, через минуту хук поставил idle,
    // и отметка «отпущено» тонула в правиле «idle мигание не трогает».
    const { svc, winMan, world } = setup({ windows: [{ id: 1, path: WEZ, title: 'a' }], agents: { 1: 'review' } });
    world.updated[1] = 1;
    svc.tick();
    world.agents[1] = 'idle';
    world.updated[1] = 2;
    svc.tick();
    winMan.flashWindow.mockClear();
    svc.dismiss('s1');
    expect(winMan.flashWindow.mock.calls).toEqual([[1, false]]);
  });

  it('следующий законченный ход после dismiss загорается снова', () => {
    const { svc, winMan, world } = setup({ windows: [{ id: 1, path: WEZ, title: 'a' }], agents: { 1: 'review' } });
    world.updated[1] = 1;
    svc.tick();
    svc.dismiss('s1');
    world.agents[1] = 'active';
    world.updated[1] = Math.floor(Date.now() / 1000) + 60;
    svc.tick();
    winMan.flashWindow.mockClear();
    world.agents[1] = 'review';
    world.updated[1] += 10;
    svc.tick();
    expect(winMan.flashWindow.mock.calls).toEqual([[1, true]]);
  });

  it('markUnread зажигает просмотренную сессию в idle и держит, пока хук не напишет новое', () => {
    const { svc, winMan, world } = setup({ windows: [{ id: 1, path: WEZ, title: 'a' }], agents: { 1: 'idle' } });
    world.updated[1] = 1;
    world.seen[1] = true;
    svc.tick();
    winMan.flashWindow.mockClear();
    svc.markUnread('s1');
    expect(winMan.flashWindow.mock.calls).toEqual([[1, true]]);
    svc.tick();
    expect(winMan.flashWindow.mock.calls).toEqual([[1, true]]);
    world.agents[1] = 'active';
    world.updated[1] = Math.floor(Date.now() / 1000) + 60;
    svc.tick();
    expect(winMan.flashWindow.mock.calls).toEqual([[1, true], [1, false]]);
  });

  it('markUnread после dismiss зажигает снова, dismiss после markUnread гасит', () => {
    const { svc, winMan, world } = setup({ windows: [{ id: 1, path: WEZ, title: 'a' }], agents: { 1: 'review' } });
    world.updated[1] = 1;
    svc.tick();
    svc.dismiss('s1');
    winMan.flashWindow.mockClear();
    svc.markUnread('s1');
    svc.dismiss('s1');
    expect(winMan.flashWindow.mock.calls).toEqual([[1, true], [1, false]]);
  });

  it('dismiss сессии без окна ничего не ломает и не зовёт аддон', () => {
    const { svc, winMan } = setup({ windows: [{ id: 1, path: WEZ, title: 'a' }], agents: { 1: 'active' } });
    svc.tick();
    winMan.flashWindow.mockClear();
    svc.dismiss('nope');
    svc.markUnread('nope');
    expect(winMan.flashWindow).not.toHaveBeenCalled();
  });

  it('фоновая команда при законченном ходе — зелёная полоса на 2%, её конец снимает полосу', () => {
    const { svc, calls, world } = setup({ windows: [{ id: 1, path: WEZ, title: 'a' }], agents: { 1: 'idle' } });
    world.shell[1] = true;
    world.seen[1] = true;
    calls.length = 0;
    svc.tick();
    expect(calls).toEqual([['progress', 1, 2, 2]]);
    calls.length = 0;
    svc.tick();
    expect(calls).toEqual([]);
    world.shell[1] = false;
    svc.tick();
    expect(calls).toEqual([['progress', 1, 0, 0]]);
  });

  it('resync([id]) — вид кнопки этого окна ставится заново', () => {
    // После addTab кнопка новая: полоса и подсветка старой пропали.
    const { svc, calls } = setup({
      windows: [{ id: 1, path: WEZ, title: 'a' }, { id: 2, path: WEZ, title: 'b' }],
      agents: { 1: 'question', 2: 'active' },
    });
    svc.tick();
    calls.length = 0;
    svc.tick();
    expect(calls, 'без resync тик ничего не ставит').toEqual([]);
    svc.resync([1]);
    svc.tick();
    expect(calls).toEqual([['progress', 1, 8, 22], ['flash', 1, true]]);
  });

  it('заглушка тоже умеет resync', () => {
    const { svc } = setup({ control: false });
    expect(() => svc.resync([1])).not.toThrow();
  });
});

describe('тихий конец хода (quiet)', () => {
  const quietSpy = () => {
    const writes = [];
    return { writes, drops: { n: 0 }, update(keys) { writes.push(keys); }, drop() { this.drops.n += 1; } };
  };

  it('тихий review не зажигает кнопку, а уже горящую гасит', () => {
    const { svc, calls, world } = setup({ windows: [{ id: 1, path: WEZ, title: 'h' }], agents: { 1: 'review' } });
    calls.length = 0;
    svc.tick();
    expect(calls).toEqual([['progress', 1, 0, 0], ['flash', 1, true]]);
    world.agents[1] = 'idle';
    world.quiet[1] = true;
    calls.length = 0;
    svc.tick();
    expect(calls).toEqual([['progress', 1, 0, 0], ['flash', 1, false]]);
  });

  it('тихий с первого тика — ничего не зажигается', () => {
    const { svc, calls, world } = setup({ windows: [{ id: 1, path: WEZ, title: 'h' }], agents: { 1: 'active' } });
    svc.tick();
    world.agents[1] = 'review';
    world.quiet[1] = true;
    calls.length = 0;
    svc.tick();
    expect(calls).toEqual([['progress', 1, 0, 0]]);
  });

  it('«непросмотрено» в слоте сильнее тихого', () => {
    const { svc, calls, world } = setup({ windows: [{ id: 1, path: WEZ, title: 'h' }], agents: { 1: 'active' } });
    svc.tick();
    Object.assign(world, { agents: { 1: 'review' }, quiet: { 1: true }, unread: { 1: true } });
    calls.length = 0;
    svc.tick();
    expect(calls).toEqual([['progress', 1, 0, 0], ['flash', 1, true]]);
  });

  it('непросмотренный итог нетихого хода тихий ход не гасит, а звонок тихого — глушится', () => {
    const spy = quietSpy();
    const { svc, calls, world } = setup({ windows: [{ id: 1, path: WEZ, title: 'h' }], agents: { 1: 'review' }, bellQuiet: spy });
    svc.tick();
    // Ответ Стасу не просмотрен, ребёнок написал, ход head кончился тихо.
    Object.assign(world, { quiet: { 1: true }, loud: { 1: true } });
    calls.length = 0;
    svc.tick();
    expect(calls).toEqual([]);
    expect(spy.writes.at(-1)).toEqual(['h']);
    // Посмотрел — тихий ход дальше гасит, как без loudAt.
    world.loud = {};
    world.agents[1] = 'idle';
    svc.tick();
    expect(calls).toEqual([['progress', 1, 0, 0], ['flash', 1, false]]);
  });

  it('markUnread зажигает тихую сессию', () => {
    const { svc, calls, world } = setup({ windows: [{ id: 1, path: WEZ, title: 'h' }], agents: { 1: 'idle' } });
    world.quiet[1] = true;
    svc.tick();
    calls.length = 0;
    world.now = 5;
    svc.markUnread('s1');
    expect(calls).toContainEqual(['flash', 1, true]);
  });

  it('пишет ключи тихих окон WezTerm в список звонка', () => {
    const spy = quietSpy();
    const { svc, world } = setup({
      windows: [{ id: 1, path: WEZ, title: '✳ pf-inbox-head' }, { id: 2, path: WEZ, title: 'kid' }],
      agents: { 1: 'review', 2: 'active' }, bellQuiet: spy,
    });
    world.quiet[1] = true;
    svc.tick();
    expect(spy.writes.at(-1)).toEqual(['pf-inbox-head']);
    world.unread[1] = true;
    svc.tick();
    expect(spy.writes.at(-1)).toEqual([]);
  });

  it('без окон WezTerm — пустой список (сердцебиение), stop() и сбой тика его убирают', () => {
    const spy = quietSpy();
    const { svc, winMan } = setup({ windows: [{ id: 2, path: WT, title: 'b' }], bellQuiet: spy });
    svc.tick();
    expect(spy.writes.at(-1)).toEqual([]);
    winMan.getVisibleWindowIds.mockImplementation(() => { throw new Error('boom'); });
    svc.tick();
    expect(spy.drops.n).toBe(1);
    svc.stop();
    expect(spy.drops.n).toBe(2);
  });

  it('сбой аддона после записи списка его не убирает', () => {
    const spy = quietSpy();
    const { svc, winMan, world } = setup({ windows: [{ id: 1, path: WEZ, title: 'head' }], agents: { 1: 'review' }, bellQuiet: spy });
    world.quiet[1] = true;
    winMan.setTaskbarProgress.mockImplementation(() => { throw new Error('addon'); });
    svc.tick();
    expect(winMan.setTaskbarProgress).toHaveBeenCalled();
    expect(spy.writes.at(-1)).toEqual(['head']);
    expect(spy.drops.n).toBe(0);
  });

  it('аддон без управления кнопками — список убирается, звенят все', () => {
    const spy = quietSpy();
    setup({ control: false, bellQuiet: spy });
    expect(spy.drops.n).toBe(1);
  });
});

describe('дети в тихих режимах звонка', () => {
  // Окно 1 — ребёнок s1, окно 2 — обычная сессия s2.
  const WINDOWS = () => [{ id: 1, path: WEZ, title: 'a' }, { id: 2, path: WEZ, title: 'b' }];
  const kids = () => new Set(['s1']);

  it('тихий режим: непросмотренный review ребёнка не мигает, обычной — мигает', () => {
    const { svc, calls, world } = setup({ windows: WINDOWS(), agents: { 1: 'review', 2: 'review' }, children: kids() });
    world.muted = true;
    calls.length = 0;
    svc.tick();
    expect(calls).toContainEqual(['flash', 2, true]);
    expect(calls).not.toContainEqual(['flash', 1, true]);
  });

  it('горящий ребёнок гаснет при включении режима', () => {
    const { svc, calls, world, logs } = setup({ windows: WINDOWS(), agents: { 1: 'review' }, children: kids() });
    calls.length = 0;
    svc.tick();
    expect(calls).toContainEqual(['flash', 1, true]);
    world.muted = true;
    calls.length = 0;
    svc.tick();
    expect(calls).toContainEqual(['flash', 1, false]);
    expect(logs.filter(l => l.includes('дети не мигают'))).toHaveLength(1);
    svc.tick();
    expect(logs.filter(l => l.includes('дети не мигают'))).toHaveLength(1);
  });

  it('режим all снова зажигает review, idle остаётся тёмным', () => {
    const review = setup({ windows: WINDOWS(), agents: { 1: 'review' }, children: kids() });
    review.world.muted = true;
    review.svc.tick();
    expect(review.calls).not.toContainEqual(['flash', 1, true]);
    review.world.muted = false;
    review.calls.length = 0;
    review.svc.tick();
    expect(review.calls).toContainEqual(['flash', 1, true]);

    const idle = setup({ windows: WINDOWS(), agents: { 1: 'idle' }, children: kids() });
    idle.world.muted = true;
    idle.svc.tick();
    idle.world.muted = false;
    idle.calls.length = 0;
    idle.svc.tick();
    expect(idle.calls.filter(c => c[0] === 'flash' && c[1] === 1 && c[2] === true)).toEqual([]);
  });

  it('вопрос и работа ребёнка в тихом режиме как раньше', () => {
    const { svc, calls, world } = setup({ windows: WINDOWS(), agents: { 1: 'question' }, children: kids() });
    world.muted = true;
    calls.length = 0;
    svc.tick();
    expect(calls).toContainEqual(['progress', 1, 8, 22]);
    expect(calls).toContainEqual(['flash', 1, true]);
    world.agents[1] = 'active';
    calls.length = 0;
    svc.tick();
    expect(calls).toContainEqual(['progress', 1, 2, 100]);
  });

  it('отметка службы зажигает ребёнка и в тихом режиме', () => {
    const { svc, calls, world } = setup({ windows: WINDOWS(), agents: { 1: 'review' }, children: kids() });
    world.muted = true;
    world.seen[1] = true;
    svc.tick();
    calls.length = 0;
    svc.markUnread('s1');
    expect(calls).toContainEqual(['flash', 1, true]);
  });

  it('«непросмотрено» в слоте зажигает ребёнка и в тихом режиме', () => {
    // claude-session-unread откатывает focusedAt, поэтому seen=false.
    const { svc, calls, world } = setup({ windows: WINDOWS(), agents: { 1: 'review' }, children: kids() });
    Object.assign(world, { muted: true, seen: { 1: false }, unread: { 1: true } });
    calls.length = 0;
    svc.tick();
    expect(calls).toContainEqual(['flash', 1, true]);
  });

  it('список детей пуст — мигают все', () => {
    const { svc, calls, world } = setup({ windows: WINDOWS(), agents: { 1: 'review' } });
    world.muted = true;
    calls.length = 0;
    svc.tick();
    expect(calls).toContainEqual(['flash', 1, true]);
  });

  it('childIds не зовётся в режиме all', () => {
    const { svc, world, childIds, logs } = setup({ windows: WINDOWS(), agents: { 1: 'review' }, children: kids() });
    svc.tick();
    svc.tick();
    expect(childIds).not.toHaveBeenCalled();
    expect(logs.filter(l => l.includes('дети'))).toEqual([]);
    world.muted = true;
    svc.tick();
    expect(childIds).toHaveBeenCalled();
  });
});

describe('cacheWarn — мигание перед остыванием кеша', () => {
  const AT = 1_000_000;
  const END = AT + 3595;
  const body = (warnMin = 10) => JSON.stringify({ warnMin, sessions: [{ id: 's1', cacheAt: AT }] });
  function waiting(state = 'review') {
    const t = setup({ windows: [{ id: 1, path: WEZ, title: 'a' }], agents: { 1: state } });
    t.world.updated[1] = AT;
    t.world.now = END - 300;
    t.svc.tick();
    t.calls.length = 0;
    return t;
  }
  const blinkTimer = timers => timers.find(t => t.ms === 750);

  it('окно на пороге получает paused 100, через кадр — свою полосу', () => {
    const { svc, calls, timers } = waiting();
    svc.cacheWarn(body());
    expect(calls).toEqual([['progress', 1, 8, 100]]);
    calls.length = 0;
    blinkTimer(timers).fn();
    expect(calls).toEqual([['progress', 1, 0, 0]]);
    calls.length = 0;
    blinkTimer(timers).fn();
    expect(calls).toEqual([['progress', 1, 8, 100]]);
  });

  it('isBlinking — мигает ли окно сейчас (для прятания кнопок)', () => {
    const { svc, world } = waiting();
    expect(svc.isBlinking(1)).toBe(false);
    svc.cacheWarn(body());
    expect(svc.isBlinking(1)).toBe(true);
    expect(svc.isBlinking(2)).toBe(false);
    world.foreground = 1;
    svc.tick();
    svc.cacheWarn(body());
    svc.stop();
    expect(svc.isBlinking(1), 'stop гасит мигание').toBe(false);
    expect(setup({ control: false }).svc.isBlinking(1), 'заглушка').toBe(false);
  });

  it('до порога не мигает', () => {
    const { svc, calls, timers, world } = waiting();
    world.now = END - 601;
    svc.cacheWarn(body());
    expect(calls).toEqual([]);
    expect(blinkTimer(timers)).toBeUndefined();
  });

  it('окно впереди снимает мигание, и тот же набор повтором его не зажигает', () => {
    const { svc, calls, timers, world } = waiting();
    svc.cacheWarn(body());
    world.foreground = 1;
    calls.length = 0;
    blinkTimer(timers).fn();
    expect(calls).toEqual([['progress', 1, 0, 0]]);
    world.foreground = 0;
    calls.length = 0;
    svc.cacheWarn(body());
    svc.tick();
    expect(calls).toEqual([]);
  });

  it('новая метка кеша после снятия мигает снова', () => {
    const { svc, calls, timers, world } = waiting();
    svc.cacheWarn(body());
    world.foreground = 1;
    blinkTimer(timers).fn();
    world.foreground = 0;
    world.now += 600;
    world.updated[1] = AT + 600;
    calls.length = 0;
    svc.cacheWarn(JSON.stringify({ warnMin: 10, sessions: [{ id: 's1', cacheAt: AT + 600 }] }));
    expect(calls).toEqual([['progress', 1, 8, 100]]);
  });

  it('warnMin 0 гасит уже мигающее окно и возвращает вид question (paused 22)', () => {
    const { svc, calls, cleared } = waiting('question');
    svc.cacheWarn(body());
    calls.length = 0;
    svc.cacheWarn(body(0));
    expect(calls).toEqual([['progress', 1, 8, 22]]);
    expect(cleared.length).toBeGreaterThan(0);
  });

  it('фоновая команда: фаза «выкл» — зелёная 2%', () => {
    const t = setup({ windows: [{ id: 1, path: WEZ, title: 'a' }], agents: { 1: 'idle' } });
    t.world.updated[1] = AT;
    t.world.shell[1] = true;
    t.world.now = END - 300;
    t.svc.tick();
    t.svc.cacheWarn(body());
    t.calls.length = 0;
    blinkTimer(t.timers).fn();
    expect(t.calls).toEqual([['progress', 1, 2, 2]]);
  });

  it('Mark seen снимает мигание', () => {
    const { svc, calls } = waiting();
    svc.cacheWarn(body());
    calls.length = 0;
    svc.dismiss('s1');
    expect(calls).toContainEqual(['progress', 1, 0, 0]);
    expect(calls).not.toContainEqual(['progress', 1, 8, 100]);
    calls.length = 0;
    svc.cacheWarn(body());
    expect(calls).toEqual([]);
  });

  it('работа агента гасит мигание, не дожидаясь нового набора', () => {
    const { svc, calls, world } = waiting();
    svc.cacheWarn(body());
    world.agents[1] = 'active';
    calls.length = 0;
    svc.tick();
    expect(calls).toContainEqual(['progress', 1, 2, 100]);
    expect(calls).not.toContainEqual(['progress', 1, 8, 100]);
  });

  it('кеш истёк — мигание кончается само', () => {
    const { svc, calls, world, cleared } = waiting();
    svc.cacheWarn(body());
    world.now = END;
    calls.length = 0;
    svc.tick();
    expect(calls).toEqual([['progress', 1, 0, 0]]);
    expect(cleared.length).toBeGreaterThan(0);
  });

  it('новый ход, ушедший в idle, не зажигает мигание на старой метке кеша', () => {
    // Ответ на 40-й минуте без фокуса окна (head пишет исполнителю), через
    // минуту хук переводит сессию в idle — старый набор ещё у службы.
    const { svc, calls, world } = waiting();
    world.now = END - 1200;
    svc.cacheWarn(body());
    world.agents[1] = 'active';
    world.updated[1] = AT + 2400;
    svc.tick();
    world.agents[1] = 'review';
    world.updated[1] = AT + 2460;
    svc.tick();
    world.agents[1] = 'idle';
    world.updated[1] = AT + 2520;
    svc.tick();
    world.now = END - 300;
    calls.length = 0;
    svc.tick();
    expect(calls).not.toContainEqual(['progress', 1, 8, 100]);
  });

  // Дамп уже несёт метку последней реплики, а запись ещё `active`: Stop-хук
  // не успел либо ход прерван. Метка живая — снимать её насовсем нельзя.
  it.each([
    ['ход кончился', 'review', 2],
    ['прерванный ход осел в idle', 'idle', 1],
  ])('active в пределах запаса метку не снимает: %s — мигает', (_, state, lag) => {
    const { svc, calls, world } = waiting();
    world.agents[1] = 'active';
    world.updated[1] = AT + 1;
    svc.tick();
    calls.length = 0;
    svc.cacheWarn(body());
    expect(calls, 'пока работает — не мигает').not.toContainEqual(['progress', 1, 8, 100]);
    world.agents[1] = state;
    world.updated[1] = AT + lag;
    svc.tick();
    expect(calls).toContainEqual(['progress', 1, 8, 100]);
  });

  it('Mark seen до порога не отменяет будущее мигание', () => {
    const { svc, calls, world } = waiting();
    world.now = END - 3000;
    svc.cacheWarn(body());
    svc.dismiss('s1');
    world.now = END - 300;
    calls.length = 0;
    svc.tick();
    expect(calls).toContainEqual(['progress', 1, 8, 100]);
  });

  it('stop() снимает полосу и у мигающего окна без вида в applied', () => {
    const { svc, calls, world } = waiting();
    world.seen[1] = true;
    svc.tick();
    svc.cacheWarn(body());
    calls.length = 0;
    svc.stop();
    expect(calls).toContainEqual(['progress', 1, 0, 0]);
  });

  it('ошибка аддона в кадре мигания не роняет таймер', () => {
    const { svc, timers, winMan, logs } = waiting();
    svc.cacheWarn(body());
    winMan.setTaskbarProgress.mockImplementation(() => { throw new Error('boom'); });
    expect(() => blinkTimer(timers).fn()).not.toThrow();
    expect(logs.some(l => l.includes('boom'))).toBe(true);
  });

  it('без мигающих таймер мигания не заведён, stop() его снимает', () => {
    const { svc, timers, cleared } = waiting();
    expect(blinkTimer(timers)).toBeUndefined();
    svc.cacheWarn(body());
    const id = timers.indexOf(blinkTimer(timers)) + 1;
    svc.stop();
    expect(cleared).toContain(id);
  });
});

describe('wakes — жёлтое мигание пробуждения после snooze', () => {
  const AT = 1_000_000;
  const WAKE = AT + 300;
  const blinkTimer = timers => timers.find(t => t.ms === 750);

  function ready(state = 'idle') {
    const t = setup({ windows: [{ id: 1, path: WEZ, title: 'a' }], agents: { 1: state } });
    t.world.updated[1] = AT;
    t.world.now = WAKE;
    t.svc.tick();
    t.calls.length = 0;
    return t;
  }

  it('мигает жёлтым после истечения snooze даже при warnMin 0 и при active', () => {
    const { svc, calls, timers } = ready('active');
    svc.cacheWarn(JSON.stringify({ warnMin: 0, sessions: [], wakes: [{ id: 's1', at: WAKE }] }));
    expect(calls).toEqual([['progress', 1, 8, 100]]);
    expect(svc.isBlinking(1)).toBe(true);
    calls.length = 0;
    blinkTimer(timers).fn();
    expect(calls).toEqual([['progress', 1, 2, 100]]);
  });

  it('до срока не мигает, после SNOOZE_BLINK_TTL_SEC (3600) гаснет сам', () => {
    const { svc, calls, world, cleared } = ready();
    world.now = WAKE - 1;
    svc.cacheWarn(JSON.stringify({ warnMin: 0, sessions: [], wakes: [{ id: 's1', at: WAKE }] }));
    expect(calls).toEqual([]);
    expect(svc.isBlinking(1)).toBe(false);
    world.now = WAKE;
    svc.tick();
    expect(calls).toEqual([['progress', 1, 8, 100]]);
    world.now = WAKE + 3600;
    calls.length = 0;
    svc.tick();
    expect(calls).toEqual([['progress', 1, 0, 0]]);
    expect(svc.isBlinking(1)).toBe(false);
    expect(cleared.length).toBeGreaterThan(0);
  });

  it('объединяет ключи cache-warn и wake на одном hwnd — фокус снимает оба', () => {
    const cacheAt = WAKE - 3300;
    const { svc, calls, timers, world } = ready('review');
    world.updated[1] = cacheAt;
    svc.cacheWarn(JSON.stringify({
      warnMin: 10,
      sessions: [{ id: 's1', cacheAt }],
      wakes: [{ id: 's1', at: WAKE }],
    }));
    expect(calls).toEqual([['progress', 1, 8, 100]]);
    world.foreground = 1;
    calls.length = 0;
    blinkTimer(timers).fn();
    expect(calls).toEqual([['progress', 1, 0, 0]]);
    world.foreground = 0;
    calls.length = 0;
    // Повтор того же набора не зажигает ни cache-warn, ни wake.
    svc.cacheWarn(JSON.stringify({
      warnMin: 10,
      sessions: [{ id: 's1', cacheAt }],
      wakes: [{ id: 's1', at: WAKE }],
    }));
    expect(calls).toEqual([]);
    // Убранный wake не мешает сохранению снятого cache-warn, а новый wake мигает.
    svc.cacheWarn(JSON.stringify({
      warnMin: 10,
      sessions: [{ id: 's1', cacheAt }],
      wakes: [],
    }));
    expect(calls).toEqual([]);
    svc.cacheWarn(JSON.stringify({
      warnMin: 10,
      sessions: [{ id: 's1', cacheAt }],
      wakes: [{ id: 's1', at: WAKE + 10 }],
    }));
    world.now = WAKE + 10;
    calls.length = 0;
    svc.tick();
    expect(calls).toEqual([['progress', 1, 8, 100]]);
  });

  it('Mark seen снимает оба ключа на одном hwnd и сохраняет снятие при warnMin 0', () => {
    const cacheAt = WAKE - 3300;
    const { svc, calls, world } = ready('review');
    world.updated[1] = cacheAt;
    svc.cacheWarn(JSON.stringify({
      warnMin: 10,
      sessions: [{ id: 's1', cacheAt }],
      wakes: [{ id: 's1', at: WAKE }],
    }));
    calls.length = 0;
    svc.dismiss('s1');
    expect(calls).toContainEqual(['progress', 1, 0, 0]);
    expect(calls).not.toContainEqual(['progress', 1, 8, 100]);
    calls.length = 0;
    // warnMin 0 очищает cache-warn ключ, но снятый wake остаётся погашенным.
    svc.cacheWarn(JSON.stringify({
      warnMin: 0,
      sessions: [{ id: 's1', cacheAt }],
      wakes: [{ id: 's1', at: WAKE }],
    }));
    expect(calls).toEqual([]);
  });

  it('снятый cache-warn сохраняется при активном wake, а снятый wake не мешает новому', () => {
    const cacheAt = WAKE - 3300;
    const { svc, calls, timers, world } = ready('review');
    world.updated[1] = cacheAt;
    // Сначала мигает только cache-warn и снимается фокусом.
    svc.cacheWarn(JSON.stringify({
      warnMin: 10,
      sessions: [{ id: 's1', cacheAt }],
      wakes: [],
    }));
    world.foreground = 1;
    blinkTimer(timers).fn();
    world.foreground = 0;
    // Затем приходит wake — он мигает, и его снятие не теряет снятый cache-warn.
    calls.length = 0;
    svc.cacheWarn(JSON.stringify({
      warnMin: 10,
      sessions: [{ id: 's1', cacheAt }],
      wakes: [{ id: 's1', at: WAKE }],
    }));
    expect(calls).toEqual([['progress', 1, 8, 100]]);
    svc.dismiss('s1');
    calls.length = 0;
    svc.cacheWarn(JSON.stringify({
      warnMin: 10,
      sessions: [{ id: 's1', cacheAt }],
      wakes: [],
    }));
    expect(calls).toEqual([]);
  });

  it('wakes хранятся по from: чужой пустой набор не стирает, свой — стирает', () => {
    const { svc, world } = ready();
    const send = (from, ...wakes) => svc.cacheWarn(JSON.stringify({ from, warnMin: 0, sessions: [], wakes }));
    send('nb', { id: 's1', at: WAKE });
    send('mac');
    expect(svc.wokenAt('s1')).toBe(WAKE * 1000);
    // Истёкший срок дашборд не прячет; для одного id берётся больший at.
    expect([...svc.snoozedIds()]).toEqual([]);
    send('mac', { id: 's1', at: WAKE + 100 });
    send('nb', { id: 's1', at: WAKE });
    expect([...svc.snoozedIds()]).toEqual(['s1']);
    send('mac');
    expect(svc.wokenAt('s1')).toBe(WAKE * 1000);
    send('nb');
    world.now = WAKE + 1;
    expect(svc.wokenAt('s1')).toBe(0);
    expect([...setup({ control: false }).svc.snoozedIds()]).toEqual([]);
  });

  it('wakes переживают рестарт службы, не дожидаясь повтора пикера', () => {
    const wakesFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'w11m-wakes-')), 'data', 'wakes.json');
    const send = (svc, from, ...wakes) => svc.cacheWarn(JSON.stringify({ from, warnMin: 0, sessions: [], wakes }));
    const first = setup({ wakesFile, now: AT }).svc;
    send(first, 'nb', { id: 's1', at: WAKE });
    send(first, 'mac', { id: 's2', at: AT - 3600 });

    const second = setup({ wakesFile, now: AT }).svc;
    expect([...second.snoozedIds()]).toEqual(['s1']);
    // Просроченное дольше жизни мигания при чтении выбрасывается.
    expect(second.wokenAt('s2')).toBe(0);
    // Unsnooze после рестарта снимает и прочитанное из файла.
    send(second, 'nb');
    expect([...setup({ wakesFile, now: AT }).svc.snoozedIds()]).toEqual([]);

    fs.writeFileSync(wakesFile, '{');
    expect([...setup({ wakesFile, now: AT }).svc.snoozedIds()]).toEqual([]);
  });

  it('файл wakes читается демоном для файла трекера', () => {
    const wakesFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'w11m-wakes-daemon-')), 'data', 'wakes.json');
    const { svc } = setup({ wakesFile, now: AT });
    const send = (from, ...wakes) => svc.cacheWarn(JSON.stringify({ from, warnMin: 0, sessions: [], wakes }));
    send('nb', { id: 's1', at: WAKE }, { id: 's2', at: WAKE, unread: true });
    send('mac', { id: 's1', at: WAKE + 60 });

    expect(snoozedUntil(wakesFile, AT)).toEqual({ s1: WAKE + 60, s2: WAKE });
  });

  it('wokenAt возвращает wake.at * 1000 после срока и 0 до него или без записи', () => {
    const { svc, world } = ready();
    expect(svc.wokenAt('s1')).toBe(0);
    expect(setup({ control: false }).svc.wokenAt('s1')).toBe(0);
    world.now = WAKE - 1;
    svc.cacheWarn(JSON.stringify({ warnMin: 0, sessions: [], wakes: [{ id: 's1', at: WAKE }] }));
    expect(svc.wokenAt('s1')).toBe(0);
    world.now = WAKE;
    expect(svc.wokenAt('s1')).toBe(WAKE * 1000);
    expect(svc.wokenAt('s2')).toBe(0);
  });

  it('wokenUnreadAt: возвращает wake.at в окне TTL только при unread: true, гасится dismiss и фокусом', () => {
    const { svc, world, timers } = ready('review');
    expect(svc.wokenUnreadAt('s1')).toBe(0);
    expect(setup({ control: false }).svc.wokenUnreadAt('s1')).toBe(0);

    // Без unread: true — 0.
    world.now = WAKE;
    svc.cacheWarn(JSON.stringify({ warnMin: 0, sessions: [], wakes: [{ id: 's1', at: WAKE }] }));
    expect(svc.wokenUnreadAt('s1')).toBe(0);

    // До срока — 0; в окне [at, at + 3600) — wake.at; после TTL — 0.
    world.now = WAKE - 1;
    svc.cacheWarn(JSON.stringify({ warnMin: 0, sessions: [], wakes: [{ id: 's1', at: WAKE, unread: true }] }));
    expect(svc.wokenUnreadAt('s1')).toBe(0);
    world.now = WAKE;
    expect(svc.wokenUnreadAt('s1')).toBe(WAKE);
    world.now = WAKE + 3599;
    expect(svc.wokenUnreadAt('s1')).toBe(WAKE);
    world.now = WAKE + 3600;
    expect(svc.wokenUnreadAt('s1')).toBe(0);

    // Фокус окна в blinkFrame гасит wokenUnreadAt.
    world.now = WAKE;
    svc.tick();
    expect(svc.wokenUnreadAt('s1')).toBe(WAKE);
    world.foreground = 1;
    blinkTimer(timers).fn();
    world.foreground = 0;
    expect(svc.wokenUnreadAt('s1')).toBe(0);
  });

  it('dismiss гасит проснувшийся wake даже до попадания окна в blinking (гонка с тиком), будущий не трогает', () => {
    const { svc, world } = ready('review');
    // Будущий snooze: dismiss во время snooze не отменяет будущее пробуждение.
    world.now = WAKE - 60;
    svc.cacheWarn(JSON.stringify({ warnMin: 0, sessions: [], wakes: [{ id: 's1', at: WAKE, unread: true }] }));
    svc.dismiss('s1');
    world.now = WAKE;
    expect(svc.wokenUnreadAt('s1')).toBe(WAKE);

    // Проснувшийся wake до очередного tick() (окно ещё не в blinking): dismiss гасит сразу.
    expect(svc.isBlinking(1)).toBe(false);
    svc.dismiss('s1');
    expect(svc.wokenUnreadAt('s1')).toBe(0);
    expect(svc.isBlinking(1)).toBe(false);
  });

  it('mergeWakes: при большем at берётся его unread, при равном at — a.unread || b.unread', () => {
    const { svc, world } = ready();
    const send = (from, ...wakes) => svc.cacheWarn(JSON.stringify({ from, warnMin: 0, sessions: [], wakes }));
    world.now = WAKE + 200;

    // Равный at: unread сохраняется независимо от порядка пикеров.
    send('nb', { id: 's1', at: WAKE, unread: true });
    send('mac', { id: 's1', at: WAKE });
    expect(svc.wokenUnreadAt('s1')).toBe(WAKE);
    send('nb', { id: 's1', at: WAKE });
    send('mac', { id: 's1', at: WAKE, unread: true });
    expect(svc.wokenUnreadAt('s1')).toBe(WAKE);

    // Больший at побеждает со своим unread (без unread — сбрасывает).
    send('nb', { id: 's1', at: WAKE + 100 });
    expect(svc.wokenUnreadAt('s1')).toBe(0);
    send('mac', { id: 's1', at: WAKE + 150, unread: true });
    expect(svc.wokenUnreadAt('s1')).toBe(WAKE + 150);
  });

  it('wakesFile сохраняет { at, unread: true } и читает старый числовой формат', () => {
    const wakesFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'w11m-wakes-unread-')), 'data', 'wakes.json');
    fs.mkdirSync(path.dirname(wakesFile), { recursive: true });
    // Старый числовой формат и новый объектный формат в одном файле.
    fs.writeFileSync(wakesFile, JSON.stringify({
      legacy: { s1: WAKE },
      modern: { s2: { at: WAKE, unread: true }, bad: null, zero: { at: 0, unread: true } },
    }));
    const loaded = setup({ wakesFile, now: WAKE }).svc;
    expect(loaded.wokenAt('s1')).toBe(WAKE * 1000);
    expect(loaded.wokenUnreadAt('s1')).toBe(0);
    expect(loaded.wokenUnreadAt('s2')).toBe(WAKE);
    expect(loaded.wokenAt('bad')).toBe(0);
    expect(loaded.wokenAt('zero')).toBe(0);

    // Персистенция новой записи с unread: true переживает рестарт.
    loaded.cacheWarn(JSON.stringify({
      from: 'nb', warnMin: 0, sessions: [],
      wakes: [{ id: 's3', at: WAKE + 10, unread: true }, { id: 's4', at: WAKE + 10 }],
    }));
    const restarted = setup({ wakesFile, now: WAKE + 10 }).svc;
    expect(restarted.wokenUnreadAt('s3')).toBe(WAKE + 10);
    expect(restarted.wokenUnreadAt('s4')).toBe(0);
    expect(restarted.wokenAt('s4')).toBe((WAKE + 10) * 1000);
  });

  it('onWakesChange зовётся только при смене wakes, а не на повторе того же набора', () => {
    const onWakesChange = vi.fn();
    const { svc } = setup({ windows: [{ id: 1, path: WEZ, title: 'a' }], agents: { 1: 'idle' }, now: AT, onWakesChange });
    svc.cacheWarn(JSON.stringify({ from: 'nb', warnMin: 0, sessions: [], wakes: [{ id: 's1', at: WAKE }] }));
    expect(onWakesChange).toHaveBeenCalledTimes(1);
    svc.cacheWarn(JSON.stringify({ from: 'nb', warnMin: 0, sessions: [], wakes: [{ id: 's1', at: WAKE }] }));
    expect(onWakesChange).toHaveBeenCalledTimes(1);
    svc.cacheWarn(JSON.stringify({ from: 'nb', warnMin: 0, sessions: [], wakes: [{ id: 's1', at: WAKE, unread: true }] }));
    expect(onWakesChange).toHaveBeenCalledTimes(2);
    svc.cacheWarn(JSON.stringify({ from: 'nb', warnMin: 0, sessions: [], wakes: [] }));
    expect(onWakesChange).toHaveBeenCalledTimes(3);
  });
});

describe('autoExtend — объединение по from, персистенция и коллбэк', () => {
  it('объединяет наборы разных отправителей и чистит только свой вклад', () => {
    const { svc } = setup();
    const send = (from, autoExtend) => svc.cacheWarn(JSON.stringify({
      from, warnMin: 0, sessions: [], ...(autoExtend === undefined ? {} : { autoExtend }),
    }));
    expect([...svc.autoExtendIds()]).toEqual([]);
    expect([...setup({ control: false }).svc.autoExtendIds()]).toEqual([]);

    send('nb', ['s1', 's2']);
    send('mac', ['s2', 's3']);
    expect([...svc.autoExtendIds()].sort()).toEqual(['s1', 's2', 's3']);

    // Пустой payload одного отправителя чистит только его вклад.
    send('nb', []);
    expect([...svc.autoExtendIds()].sort()).toEqual(['s2', 's3']);

    // Отсутствующее поле autoExtend трактуется как пустой набор для этого отправителя.
    send('mac');
    expect([...svc.autoExtendIds()]).toEqual([]);
  });

  it('autoExtend переживает рестарт службы из autoExtendFile', () => {
    const autoExtendFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'w11m-extend-')), 'data', 'auto-extend.json');
    const send = (svc, from, autoExtend) => svc.cacheWarn(JSON.stringify({
      from, warnMin: 0, sessions: [], autoExtend,
    }));
    const first = setup({ autoExtendFile }).svc;
    send(first, 'nb', ['s1', 's2']);
    send(first, 'mac', ['s3']);

    const second = setup({ autoExtendFile }).svc;
    expect([...second.autoExtendIds()].sort()).toEqual(['s1', 's2', 's3']);

    send(second, 'nb', []);
    expect([...setup({ autoExtendFile }).svc.autoExtendIds()]).toEqual(['s3']);

    // Битый файл не роняет старт.
    fs.writeFileSync(autoExtendFile, '{');
    expect([...setup({ autoExtendFile }).svc.autoExtendIds()]).toEqual([]);
  });

  it('onAutoExtendChange зовётся только при изменении объединения', () => {
    const onAutoExtendChange = vi.fn();
    const { svc } = setup({ onAutoExtendChange });
    const send = (from, autoExtend) => svc.cacheWarn(JSON.stringify({ from, warnMin: 0, sessions: [], autoExtend }));

    send('nb', ['s1']);
    expect(onAutoExtendChange).toHaveBeenCalledTimes(1);
    // Повтор того же набора — без вызова.
    send('nb', ['s1']);
    expect(onAutoExtendChange).toHaveBeenCalledTimes(1);
    // Второй отправитель добавил тот же id — объединение не изменилось.
    send('mac', ['s1']);
    expect(onAutoExtendChange).toHaveBeenCalledTimes(1);
    // Новый id — вызов.
    send('mac', ['s1', 's2']);
    expect(onAutoExtendChange).toHaveBeenCalledTimes(2);
    // Первый очистил s1, но s1 ещё у mac — объединение не изменилось.
    send('nb', []);
    expect(onAutoExtendChange).toHaveBeenCalledTimes(2);
    // Второй очистил всё — вызов.
    send('mac', []);
    expect(onAutoExtendChange).toHaveBeenCalledTimes(3);
  });
});

it('flash только у своего агента до и после регистрации, после auto и закрытия снова решает заголовок', () => {
  const entries = new Map([
    ['agy', { mode: 'background', boundAgent: true, hwnd: 1 }],
    ['spawn', { mode: 'background', pendingAgent: 'codex', hwnd: 2 }],
  ]);
  const taskbarHideStore = { ids: () => [...entries.keys()], get: id => entries.get(id) };
  const windows = [1, 2].map(id => ({ id, path: WEZ, title: 'same' }));
  const { svc, winMan, world } = setup({ windows, taskbarHideStore });
  let question = 'agy';
  winMan.claudeWtWindowAgents.mockImplementation(list => list.map(w => {
    const sessionId = w.taskbarSessionId ?? (w.title === 'same' ? 'agy' : w.title);
    if (sessionId === 'spawn') return { id: w.id, sessionId, agentState: null };
    return { id: w.id, sessionId, agentState: sessionId === question ? 'question' : 'active' };
  }));
  function flashes() {
    winMan.flashWindow.mockClear();
    svc.tick();
    return winMan.flashWindow.mock.calls.filter(([, on]) => on).map(([id]) => id);
  }
  expect(flashes()).toEqual([1]);
  entries.delete('spawn');
  entries.set('codex', { mode: 'background', boundAgent: true, hwnd: 2 });
  question = 'codex';
  expect(flashes()).toEqual([2]);
  entries.delete('codex');
  question = null;
  expect(flashes()).toEqual([]);
  question = 'agy';
  expect(flashes()).toEqual([1]);
  world.windows = [];
  flashes();
  entries.delete('agy');
  world.windows = [{ id: 1, path: WEZ, title: 'new' }];
  question = 'new';
  expect(flashes()).toEqual([1]);
});
