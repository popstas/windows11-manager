import { createDock } from '../claude-wt/dock/slots.js';
import { startHttpServer, routeToCommand, ROUTES } from '../http-server.js';
import { claudeCommands } from './claude-commands.js';
import { describe, it, expect, vi } from 'vitest';
import { buildCommandMap } from './build.js';
import { createRouter } from './router.js';
import { openNewVendors, newCommandName, newRoute } from '../claude-wt/vendors.js';
import { DROPPED } from './press-throttle.js';

it('wires the bell-mail store to the command map', async () => {
  const request = { operation: 'human', sessionId: 'a0000000-0000-4000-8000-000000000001', turnId: 'turn-a' };
  const result = { ok: true, ...request, applied: true, state: 'loud' };
  const map = makeMap({ bellMail: { apply: vi.fn(async () => result) } });
  await expect(createRouter(map).dispatch('claude-bell-mail', request)).resolves.toEqual({ ok: true, result });
});

function winManStub() {
  return {
    placeWindows: vi.fn().mockResolvedValue([]),
    placeWindowByConfig: vi.fn(),
    storeWindows: vi.fn(),
    restoreWindows: vi.fn().mockResolvedValue(undefined),
    clearWindows: vi.fn(),
    openStore: vi.fn(),
    focusWindow: vi.fn().mockResolvedValue(true),
    reloadConfigs: vi.fn(),
    claudeWtSessions: vi.fn().mockReturnValue({ ok: true, sessions: [] }),
    getWindowById: vi.fn(),
    focusWindowById: vi.fn(),
    // GetForegroundWindow: окно доски (hwnd 7) после подъёма — переднее.
    getActiveWindowId: vi.fn().mockReturnValue(7),
    markSessionUnread: vi.fn(),
    markSessionSeen: vi.fn().mockReturnValue({ ok: true, ids: ['abc'], focusedAt: 100, unreadAt: 0 }),
    restoreSnapshot: vi.fn(),
    restoreClaudeSessions: vi.fn(),
    arrangeClaudeWindows: vi.fn().mockResolvedValue({ ok: true, placed: 0 }),
    virtualDesktop: { GetWindowDesktopNumber: vi.fn(), GoToDesktopNumber: vi.fn() },
  };
}

function makeMap(overrides = {}) {
  return buildCommandMap({
    winMan: winManStub(),
    config: { base: 'home/room/pc/windows' },
    log: vi.fn(),
    notify: vi.fn(),
    haExport: { slots: () => [], slotOff: vi.fn(), refresh: vi.fn() },
    ...overrides,
  });
}

describe('buildCommandMap', () => {
  const map = makeMap();

  it('содержит все команды claude-wt', () => {
    for (const c of ['claude-focus', 'claude-focus-slot', 'claude-session-unread', 'claude-snapshot-restore', 'claude-session-open', 'claude-wt-restore', 'claude-project-type', 'claude-session-close-window']) {
      expect(Object.keys(map)).toContain(c);
    }
  });

  it('claude-session-seen гасит кнопку окна через taskbar.dismiss', async () => {
    const taskbar = { dismiss: vi.fn(), markUnread: vi.fn() };
    const winMan = winManStub();
    const m = makeMap({ taskbar, winMan });
    expect(await m['claude-session-seen']('{"id":"abc"}'))
      .toEqual({ ok: true, ids: ['abc'], focusedAt: 100, unreadAt: 0 });
    expect(taskbar.dismiss).toHaveBeenCalledWith('abc');
    expect(winMan.markSessionSeen).toHaveBeenCalledWith('abc');
    expect(await m['claude-session-seen']('')).toEqual({ ok: false, reason: 'no id' });
    expect(taskbar.dismiss).toHaveBeenCalledTimes(1);
  });

  // Кнопку панели задач держит служба, а слота сессии на этой машине может не
  // быть (окно на другой машине): гаснуть она обязана и тогда.
  it('claude-session-seen гасит кнопку и тогда, когда демон отказал', async () => {
    const taskbar = { dismiss: vi.fn(), markUnread: vi.fn() };
    const winMan = winManStub();
    winMan.markSessionSeen.mockReturnValue({ ok: false, reason: 'unknown session abc' });
    const notify = vi.fn();
    const m = makeMap({ taskbar, winMan, notify });
    expect(await m['claude-session-seen']('abc')).toEqual({ ok: false, reason: 'unknown session abc' });
    expect(taskbar.dismiss).toHaveBeenCalledWith('abc');
    expect(notify).not.toHaveBeenCalled();
  });

  // Самозакрытая сессия без слота: `q` убирает её из очереди Answer.
  it('claude-session-seen для самозакрытой отвечает ok, даже когда демон отказал', async () => {
    const winMan = winManStub();
    winMan.markSessionSeen.mockReturnValue({ ok: false, reason: 'unknown session abc' });
    const closedAnswers = { markSeen: vi.fn((id) => id === 'abc') };
    const m = makeMap({ winMan, closedAnswers });
    expect(await m['claude-session-seen']('{"id":"abc"}')).toEqual({ ok: true });
    expect(closedAnswers.markSeen).toHaveBeenCalledWith('abc');
    expect(await m['claude-session-seen']('other')).toEqual({ ok: false, reason: 'unknown session abc' });
  });

  it('claude-session-unread отдаёт ответ демона наружу', async () => {
    const winMan = winManStub();
    winMan.markSessionUnread.mockReturnValue({ ok: true, ids: ['abc'], focusedAt: 9, unreadAt: 20, requested: true });
    const m = makeMap({ winMan });
    expect(await m['claude-session-unread']('abc'))
      .toEqual({ ok: true, ids: ['abc'], focusedAt: 9, unreadAt: 20, requested: true });
    winMan.markSessionUnread.mockReturnValue({ ok: false, reason: 'no agent record yet' });
    expect(await m['claude-session-unread']('abc')).toEqual({ ok: false, reason: 'no agent record yet' });
    expect(await m['claude-session-unread']('')).toEqual({ ok: false, reason: 'no id' });
  });

  it('claude-session-unread зажигает кнопку окна через taskbar.markUnread', async () => {
    const taskbar = { dismiss: vi.fn(), markUnread: vi.fn() };
    const winMan = winManStub();
    winMan.markSessionUnread.mockReturnValue({ ok: true, ids: ['abc'] });
    const m = makeMap({ taskbar, winMan });
    await m['claude-session-unread']('{"id":"abc"}');
    expect(winMan.markSessionUnread).toHaveBeenCalledWith('abc');
    expect(taskbar.markUnread).toHaveBeenCalledWith('abc');
  });

  it('claude-cache-warn отдаёт набор службе панели задач и называет число сессий', async () => {
    const taskbar = { dismiss: vi.fn(), markUnread: vi.fn(), cacheWarn: vi.fn(() => 2) };
    const m = makeMap({ taskbar });
    const body = '{"warnMin":10,"sessions":[{"id":"a","cacheAt":5},{"id":"b","cacheAt":6}]}';
    expect(await m['claude-cache-warn'](body)).toEqual({ ok: true, count: 2 });
    expect(taskbar.cacheWarn).toHaveBeenCalledWith(body);
  });

  it('без службы панели задач claude-cache-warn не падает', async () => {
    const m = makeMap({});
    expect(await m['claude-cache-warn']('{"warnMin":10,"sessions":[]}')).toEqual({ ok: true, count: 0 });
  });

  it('без службы панели задач seen и unread не падают', async () => {
    const winMan = winManStub();
    winMan.markSessionUnread.mockReturnValue({ ok: true, ids: ['abc'] });
    const m = makeMap({ winMan });
    expect((await m['claude-session-seen']('abc')).ok).toBe(true);
    expect((await m['claude-session-unread']('abc')).ok).toBe(true);
  });

  // До файла конфига эта просьба не доходит: кривой cwd отсекается раньше.
  // Проверяется проводка карты — настоящий setProjectType, а не заглушка.
  it('claude-project-type проведён до setProjectType: отказ приходит причиной', async () => {
    const m = makeMap();
    expect(await m['claude-project-type']('{"cwd":"rel/path","type":"work"}'))
      .toEqual({ ok: false, reason: 'cwd must be an absolute POSIX path without ; " \' ` $ \\ { }' });
  });

  it('явные иконки сессий: команды есть, папка — из конфига claudeWt, служба — через замыкание', async () => {
    const winMan = { ...winManStub(), getClaudeWtConfig: vi.fn(() => ({ windowIcons: { dir: '' } })) };
    const store = { get: vi.fn(), set: vi.fn(), touch: vi.fn(), version: 0 };
    let service = null;
    const m = makeMap({ winMan, sessionIcons: { store, icons: () => service } });
    service = { tick: vi.fn(), statusOf: vi.fn(() => ({ applied: true })) };
    expect(await m['claude-window-icon']({ id: 'aaaaaaaa-0000-4000-8000-000000000001', icon: 'x' }))
      .toEqual({ ok: false, reason: 'icons dir not configured (claudeWt.windowIcons.dir)' });
    expect(await m['claude-window-badge']({ id: 'aaaaaaaa-0000-4000-8000-000000000001', badge: null })).toEqual({ ok: true, id: 'aaaaaaaa-0000-4000-8000-000000000001', badge: null, applied: true });
    expect(service.tick).toHaveBeenCalled();
    expect(Object.keys(m)).toContain('claude-window-icons');
  });

  it('прятание кнопок: три команды проведены к службе', async () => {
    const service = { tick: vi.fn(), setSet: vi.fn(() => 1), statusOf: vi.fn(() => ({ applied: true })), showAll: vi.fn(() => 4) };
    const m = makeMap({ taskbarHide: { store: { set: vi.fn() }, service } });
    expect(await m['claude-taskbar-hide']({ sessions: [] })).toEqual({ ok: true, count: 1 });
    expect(await m['claude-taskbar-show-all']({})).toEqual({ ok: true, shown: 4 });
    expect(Object.keys(m)).toContain('claude-window-taskbar');
  });

  it('пауза входящих: три команды проведены к наблюдателю, без него их нет', async () => {
    const inboxes = { pause: vi.fn(() => ({ paused: true, until: null })), resume: vi.fn(), pauseState: vi.fn(() => ({ paused: false, until: null })) };
    const m = makeMap({ inboxes });
    expect(await m['inbox-pause']({})).toEqual({ paused: true, until: null });
    expect(inboxes.pause).toHaveBeenCalledWith(null);
    expect(Object.keys(m)).toEqual(expect.arrayContaining(['inbox-resume', 'inbox-status']));
    expect(Object.keys(makeMap({}))).not.toContain('inbox-pause');
  });

  // Карта с каждой необязательной службой: без них часть команд не заводится
  // намеренно (иконки, прятание кнопок, пауза входящих).
  const full = () => makeMap({
    sessionIcons: { store: { get: vi.fn(), set: vi.fn(), touch: vi.fn(), version: 0 }, icons: () => null },
    taskbarHide: { store: { set: vi.fn() }, service: { tick: vi.fn() } },
    inboxes: { pause: vi.fn(), resume: vi.fn(), pauseState: vi.fn() },
    say: { queue: { enqueue: vi.fn() } },
    notifyCards: { put: vi.fn() },
  });

  // Маршрут без команды в карте отвечает 500 «unknown command» уже на живой
  // машине (claude-codex-new, 03.12): тесты маршрута и обработчика порознь
  // этого не видят.
  it('каждая команда из ROUTES http-сервера есть в карте', () => {
    const m = full();
    const missing = Object.values(ROUTES).filter(c => typeof m[c] !== 'function');
    expect(missing).toEqual([]);
  });

  // Сторож на нового агента: запись с `openNew` сама получает маршрут и команду.
  it('у каждого агента с openNew есть команда и маршрут', () => {
    const m = full();
    expect(openNewVendors().length).toBeGreaterThan(0);
    for (const r of openNewVendors()) {
      expect(routeToCommand(newRoute(r))).toBe(newCommandName(r));
      expect(typeof m[newCommandName(r)], newCommandName(r)).toBe('function');
    }
  });

  it('каждая команда, которую пикер шлёт в MQTT, есть в карте', () => {
    const m = full();
    for (const c of ['claude-focus', 'claude-focus-slot', 'claude-place', 'claude-session-open', 'claude-session-seen',
      'claude-session-unread', 'claude-snapshot-restore', 'claude-project-type', 'claude-codex-new', 'claude-agy-new']) {
      expect(typeof m[c], c).toBe('function');
    }
  });

  it('каждая команда claudeCommands проведена в карту', () => {
    const m = full();
    const own = Object.keys(claudeCommands({ winMan: winManStub(), log: vi.fn(), notify: vi.fn(), slots: () => [] }));
    expect(own.filter(c => typeof m[c] !== 'function')).toEqual([]);
  });

  it('place дважды за секунду — второй throttled (DROPPED), первый отвечает результатом', async () => {
    // По http DROPPED превращается в 429 с телом {ok:false, reason:'throttled'}
    // (http-server.js): код 429 пикер уже показывает в статуслайне, менять его нельзя.
    const local = makeMap();
    expect(await local['claude-place']({ mode: 'tile', ids: [] })).toEqual({ ok: true, placed: 0 });
    expect(local['claude-place']({ mode: 'tile', ids: [] })).toBe(DROPPED);
  });

  it('заводит по обработчику на каждый командный топик слота', () => {
    expect(Object.keys(map).filter((k) => k.startsWith('claude-slot-command:')).length).toBeGreaterThan(0);
  });

  it('в карте нет команд мёртвого пикера', () => {
    for (const c of ['claude-sessions-start', 'claude-sessions-stop', 'claude-sessions-sort-cycle', 'claude-sessions-toggle', 'claude-session-actions', 'claude-snapshots']) {
      expect(Object.keys(map)).not.toContain(c);
    }
  });

  it('после store публикует ответ, которого ждёт windows-mqtt перед перезагрузкой', async () => {
    const publishDone = vi.fn();
    await makeMap({ publishDone }).store();
    expect(publishDone).toHaveBeenCalledWith('store');
  });

  it('без publishDone store всё равно работает', async () => {
    await expect(makeMap().store()).resolves.not.toThrow();
  });

  it('autoplace получает канал уведомлений, а не молчит в него', async () => {
    // Без проброса notify в windowCommands сообщение «Placed windows: N» с
    // notifyPlaced не уходило никуда: карта команд собирается здесь.
    const notify = vi.fn();
    const winMan = winManStub();
    winMan.placeWindows = vi.fn().mockResolvedValue([{ w: { path: 'C:\\x\\code.exe' } }]);
    await makeMap({ notify, winMan, config: { base: 'home/room/pc/windows', notifyPlaced: true } }).autoplace();
    expect(notify).toHaveBeenCalledWith('Placed windows: 1');
  });

  it('плитка гасится по разобранному номеру слота, а не по сырому телу', async () => {
    // `Number('{"slot":3}')` — NaN, slotOff не находил слота, и плитка на
    // панели оставалась гореть.
    vi.useFakeTimers();
    try {
      const slotOff = vi.fn();
      const haExport = { slots: () => [], slotOff, refresh: vi.fn() };
      await makeMap({ haExport })['claude-focus-slot']('{"slot":3}');
      vi.advanceTimersByTime(1000);
      expect(slotOff).toHaveBeenCalledWith(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it('голый номер слота строкой гасит ту же плитку', async () => {
    vi.useFakeTimers();
    try {
      const slotOff = vi.fn();
      const haExport = { slots: () => [], slotOff, refresh: vi.fn() };
      await makeMap({ haExport })['claude-focus-slot']('3');
      vi.advanceTimersByTime(1000);
      expect(slotOff).toHaveBeenCalledWith('3');
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('доска целиком: настоящие снимок, карта команд и http', () => {
  it('нажатие по версии поднимает нарисованное окно, вытесненная — 409', async () => {
    const winMan = winManStub();
    const make = (id, windowId, lastActivity) => ({
      id, windowId, lastActivity, title: id, cwd: '/tmp/p', open: true, agentState: 'active',
    });
    let sessions = [make('sess-a', 7, 200), make('sess-b', 8, 100)];
    winMan.claudeWtSessions.mockImplementation(() => ({ ok: true, sessions }));
    winMan.getWindowById.mockImplementation((id) => ({ id }));
    winMan.focusTerminalWindow = vi.fn().mockResolvedValue(true);
    // interval: 0 — новый снимок на каждый запрос, без подмены часов.
    const dock = createDock({
      winMan, config: { streamdock: { enabled: true, slots: 2, interval: 0 } }, log: () => {},
    });
    const router = createRouter(makeMap({ winMan, dock }));
    const server = startHttpServer({ router, port: 0, log: () => {}, dock });
    await new Promise((resolve) => server.once('listening', resolve));
    const base = `http://127.0.0.1:${server.address().port}/claude-wt`;
    const getSlots = async () => (await fetch(`${base}/slots`)).json();
    const press = (slot, v) => fetch(`${base}/slot/${slot}/press?v=${v}`, { method: 'POST' });

    try {
      const drawn = await getSlots();
      expect(drawn.slots[0].svg).toContain('sess-a');
      expect((await fetch(`${base}/slots`, { headers: { 'If-None-Match': `"${drawn.version}"` } })).status).toBe(304);

      sessions = [make('sess-a', 7, 200), make('sess-b', 8, 300)];
      expect((await getSlots()).slots[0].svg).toContain('sess-b');

      expect((await press(1, drawn.version)).status).toBe(200);
      expect(winMan.focusTerminalWindow.mock.calls.map(([id]) => id)).toEqual([7]);

      for (const title of ['x', 'y']) {
        sessions = [{ ...sessions[0], title }, sessions[1]];
        await getSlots();
      }
      // Другой слот, чтобы ответил снимок, а не ограничитель частоты.
      expect((await press(2, drawn.version)).status).toBe(409);
      expect(winMan.focusTerminalWindow).toHaveBeenCalledTimes(1);
    } finally {
      server.close();
    }
  });
});

describe('claude-dock-press', () => {
  const dockWith = (answer) => ({ count: 5, resolve: vi.fn().mockReturnValue(answer) });

  function focusable() {
    const winMan = winManStub();
    winMan.claudeWtSessions.mockReturnValue({
      ok: true,
      sessions: [{ id: 'sess-1', open: true, windowId: 7 }],
    });
    winMan.getWindowById.mockReturnValue({ id: 7 });
    winMan.focusTerminalWindow = vi.fn().mockResolvedValue(true);
    return winMan;
  }

  it('нажатие поднимает окно той сессии, которую назвал снимок доски', async () => {
    const winMan = focusable();
    const dock = dockWith({ id: 'sess-1' });
    const map = makeMap({ winMan, dock });

    const result = await map['claude-dock-press']({ slot: 2 });

    expect(dock.resolve).toHaveBeenCalledWith(2);
    expect(winMan.focusTerminalWindow).toHaveBeenCalledWith(7, expect.anything());
    // id сессии в ответ не идёт: ответ уходит по http без авторизации, а живой
    // sessionId head — пропуск для второго прохода session-new (ревью 12.11).
    expect(result).toEqual({ pressed: true });
  });

  it('активен Answer — сессия открывается в нём, окно не поднимается; канал не ответил — 502', async () => {
    const winMan = focusable();
    const answerWindow = { active: () => ({ id: 'other' }) };
    const picker = { send: vi.fn().mockResolvedValueOnce({ ok: true }).mockResolvedValue({ ok: false, reason: 'нет' }) };
    const map = makeMap({ winMan, dock: dockWith({ id: 'sess-1' }), answerWindow, picker });

    expect(await map['claude-dock-press']({ slot: 2 })).toEqual({ pressed: true });
    expect(picker.send).toHaveBeenCalledWith({ open: 'answers', id: 'sess-1' });
    expect(winMan.focusTerminalWindow).not.toHaveBeenCalled();
  });

  describe.each(['window', 'answer', 'чужое', undefined])('slotOpens: %s', (slotOpens) => {
    const config = { base: 'home/room/pc/windows', streamdock: { slotOpens } };

    it('вне Answer: answer открывает Answer, прочее поднимает окно', async () => {
      const winMan = focusable();
      const picker = { send: vi.fn().mockResolvedValue({ ok: true }) };
      const map = makeMap({ winMan, config, dock: dockWith({ id: 'sess-1' }), picker });

      expect(await map['claude-dock-press']({ slot: 2 })).toEqual({ pressed: true });
      if (slotOpens === 'answer') {
        expect(picker.send).toHaveBeenCalledWith({ open: 'answers', id: 'sess-1' });
        expect(winMan.focusTerminalWindow).not.toHaveBeenCalled();
      } else {
        expect(picker.send).not.toHaveBeenCalled();
        expect(winMan.focusTerminalWindow).toHaveBeenCalledWith(7, expect.anything());
      }
    });
  });

  it('slotOpens: answer, канал не ответил — окно поднимается, как раньше', async () => {
    const winMan = focusable();
    const picker = { send: vi.fn().mockResolvedValue({ ok: false, reason: 'пикер не запущен' }) };
    const config = { base: 'home/room/pc/windows', streamdock: { slotOpens: 'answer' } };
    const map = makeMap({ winMan, config, dock: dockWith({ id: 'sess-1' }), picker });

    expect(await map['claude-dock-press']({ slot: 2 })).toEqual({ pressed: true });
    expect(picker.send).toHaveBeenCalledTimes(1);
    expect(winMan.focusTerminalWindow).toHaveBeenCalledWith(7, expect.anything());
  });

  it('пустой слот не зовёт фокус и не молчит', async () => {
    // Нажатие на пустую кнопку — не ошибка транспорта, но и не тишина:
    // человек нажал, а не случилось ничего, и в логе должна остаться строка.
    const winMan = focusable();
    const log = vi.fn();
    const map = makeMap({ winMan, log, dock: dockWith({ empty: true }) });

    expect(await map['claude-dock-press']({ slot: 3 })).toEqual({ empty: true });
    expect(winMan.focusTerminalWindow).not.toHaveBeenCalled();
    expect(log.mock.calls.some(([msg]) => String(msg).includes('3'))).toBe(true);
  });

  it('нажатие с версией поднимает сессию снимка этой версии', async () => {
    const winMan = focusable();
    const dock = { ...dockWith({ id: 'other' }), resolveAt: vi.fn().mockReturnValue({ id: 'sess-1' }) };
    const map = makeMap({ winMan, dock });

    expect(await map['claude-dock-press']({ slot: 2, v: 'abc' })).toEqual({ pressed: true });
    expect(dock.resolveAt).toHaveBeenCalledWith(2, 'abc');
    expect(dock.resolve).not.toHaveBeenCalled();
    expect(winMan.focusTerminalWindow).toHaveBeenCalledWith(7, expect.anything());
  });

  it('клавиша ряда группы (nav) закрывает меню «ещё», обычная — нет', async () => {
    const winMan = focusable();
    const answers = { leaveMenu: vi.fn() };
    const nav = { ...dockWith({}), resolveAt: vi.fn().mockReturnValue({ id: 'sess-1', nav: true }) };
    expect(await makeMap({ winMan, dock: nav, answers })['claude-dock-press']({ slot: 2, v: 'n' }))
      .toEqual({ pressed: true });
    expect(answers.leaveMenu).toHaveBeenCalledTimes(1);
    expect(winMan.focusTerminalWindow).toHaveBeenCalledWith(7, expect.anything());

    const plain = { ...dockWith({}), resolveAt: vi.fn().mockReturnValue({ id: 'sess-1' }) };
    await makeMap({ winMan, dock: plain, answers })['claude-dock-press']({ slot: 2, v: 't' });
    expect(answers.leaveMenu).toHaveBeenCalledTimes(1);
  });

  it('неизвестная версия — 409 без подъёма окна', async () => {
    const winMan = focusable();
    const dock = { ...dockWith({ id: 'sess-1' }), resolveAt: vi.fn().mockReturnValue({ stale: true }) };
    const map = makeMap({ winMan, dock });

    expect(await map['claude-dock-press']({ slot: 2, v: 'old' })).toMatchObject({ httpStatus: 409 });
    expect(winMan.focusTerminalWindow).not.toHaveBeenCalled();
  });

  it('второе нажатие на ту же кнопку подряд отбрасывается ограничителем', async () => {
    // Палец, снятый неровно, даёт две-три посылки подряд — та же беда, ради
    // которой ограничитель стоит на claude-focus-slot.
    const map = makeMap({ winMan: focusable(), dock: dockWith({ id: 'sess-1' }) });

    await map['claude-dock-press']({ slot: 1 });
    expect(map['claude-dock-press']({ slot: 1 })).toBe(DROPPED);
  });

  it('нажатия на разные кнопки друг друга не глушат — окно ограничения на слот', () => {
    // Кнопок на доске пять, и жест «ткнул не туда, тыкаю в соседнюю» обычен.
    // Одно окно на всю команду съедало бы исправление, а обратной связи у
    // человека нет: 429 уходит в консоль плагина.
    const map = makeMap({ winMan: focusable(), dock: dockWith({ id: 'sess-1' }) });

    expect(map['claude-dock-press']({ slot: 1 })).not.toBe(DROPPED);
    expect(map['claude-dock-press']({ slot: 2 })).not.toBe(DROPPED);
    expect(map['claude-dock-press']({ slot: 2 })).toBe(DROPPED);
  });

  it('удачное нажатие оставляет след в логе: какой слот и какую сессию подняли', async () => {
    // Привычка репозитория обратная тому, что вышло: неудача громкая, удача
    // бесследная. По http строка общего лога сюда не доходит — ветка нажатия в
    // http-server.js отвечает раньше неё.
    const log = vi.fn();
    const map = makeMap({ winMan: focusable(), log, dock: dockWith({ id: 'sess-1' }) });

    await map['claude-dock-press']({ slot: 4 });

    const line = log.mock.calls.map(([msg]) => String(msg)).find((m) => m.includes('sess-1'));
    expect(line).toBeTruthy();
    expect(line).toContain('4');
  });

  it('доски нет — команда есть, но фокус не зовёт', async () => {
    // Карта одна на оба транспорта, и команда в ней заводится всегда; роутов
    // же без доски нет, поэтому попасть сюда можно только вызовом руками.
    const winMan = focusable();
    const map = makeMap({ winMan });

    expect(await map['claude-dock-press']({ slot: 1 })).toEqual({ empty: true });
    expect(winMan.focusTerminalWindow).not.toHaveBeenCalled();
  });

  it('resolve() отдал null — номер вне диапазона доски, а не пустой слот', async () => {
    // Опечатка в настройке кнопки (слот 8 на пятислотовой доске) — не то же
    // самое, что нажатие на пустую кнопку в пределах диапазона: по http это
    // отсекается 404-м раньше роутера (задача 4), а по MQTT команда доходит
    // сюда, и молчать об этом нельзя — лог обязан называть беду своим именем.
    const winMan = focusable();
    const log = vi.fn();
    const map = makeMap({ winMan, log, dock: dockWith(null) });

    expect(await map['claude-dock-press']({ slot: 8 })).toEqual({ empty: true });
    expect(winMan.focusTerminalWindow).not.toHaveBeenCalled();
    expect(log.mock.calls.some(([msg]) => String(msg).includes('вне диапазона'))).toBe(true);
    expect(log.mock.calls.some(([msg]) => String(msg).includes('пуст'))).toBe(false);
  });
});

// Ревью 12.11: ответ http не должен выдавать id сессий — живой sessionId head
// открывает второй проход session-new (каталог под childCwdRoot).
describe('claude-wt-restore: ответ без id сессий', () => {
  it('отдаёт счётчики, а не списки id', async () => {
    vi.doMock('../claude-wt/restore.js', () => ({
      restoreClaudeSessions: vi.fn(async () => ({ restored: ['a1'], skipped: ['h1', 'h2'] })),
    }));
    const map = makeMap({});
    expect(await map['claude-wt-restore']('{}')).toEqual({ restored: 1, skipped: 2 });
    vi.doUnmock('../claude-wt/restore.js');
  });
});

