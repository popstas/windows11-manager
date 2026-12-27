import { describe, it, expect, vi } from 'vitest';
import { createAnswers } from './answers.js';
import { normalizeDockMenu } from './menu.js';

// Меню «ещё…» на клавишах ответов. Всё внешнее подменено, пути придуманы.
const WEZ = 'C:\\Program Files\\WezTerm\\wezterm-gui.exe';
const PR = 'https://github.com/owner/repo/pull/94';

function setup({ sessions, active = 10, timeoutMs = 10_000, focus = null } = {}) {
  const world = {
    time: 10_000,
    active,
    timers: [],
    // Сессии трекера: `claudeWtSessions`.
    sessions: sessions ?? [
      { id: 'sess-demo', cwd: '/home/u/projects/demo', pr_url: PR, vendor: '' },
      { id: 'sess-other', cwd: '/home/u/projects/other', pr_url: '', vendor: 'codex' },
    ],
    // Слоты доски: версия → номер → id.
    slots: { s1: { 1: 'sess-demo', 2: 'sess-other', 3: null } },
    open: {},
  };
  const logs = [];
  let id = 0;
  const winMan = {
    getActiveWindowId: vi.fn(() => world.active),
    getWindowById: vi.fn((hwnd) => (hwnd === 10
      ? { path: WEZ, processId: 42, getTitle: () => 'demo' }
      : hwnd === 20 ? { path: 'C:\\Windows\\notepad.exe', processId: 44, getTitle: () => 'x' } : null)),
    claudeWtWindowChoices: vi.fn(({ title }) => (title === 'demo'
      ? { sessionId: 'sess-demo', title: 'demo', state: 'review', cwd: '/home/u/projects/demo', commands: [{ label: 'log', text: '/worklog' }] }
      : null)),
    claudeWtSessions: vi.fn(() => ({ ok: true, sessions: world.sessions })),
    getClaudeWtConfig: vi.fn(() => ({
      dockMenu: normalizeDockMenu({ timeoutMs, pathMap: { remote: '/home/u', local: 'V:' } }),
    })),
  };
  const dock = {
    resolveAt: vi.fn((n, version) => {
      if (n < 1 || n > 5) return null;
      const frame = world.slots[version];
      if (!frame) return { stale: true };
      return frame[n] ? { id: frame[n] } : { empty: true };
    }),
  };
  const opened = [];
  const opener = (name) => vi.fn(async (item) => {
    opened.push([name, item.target]);
    return world.open[name] ?? { ok: true, action: name };
  });
  const openers = Object.fromEntries(['terminal', 'zed', 'explorer', 'open-agent', 'pr'].map((n) => [n, opener(n)]));
  const wezterm = { list: vi.fn(), getText: vi.fn(), send: vi.fn() };
  const setTimer = vi.fn((fn, ms) => {
    const t = { fn, at: world.time + ms, cleared: false, unref: vi.fn() };
    world.timers.push(t);
    return t;
  });
  const clearTimer = vi.fn((t) => { if (t) t.cleared = true; });
  const onChange = vi.fn();
  const answers = createAnswers({
    winMan, wezterm, log: (msg, level = 'info') => logs.push(`${level}: ${msg}`),
    now: () => world.time, randomId: () => `v${++id}`, defer: (fn) => fn(),
    dock, openers, findZedExe: () => 'C:\\Zed\\Zed.exe', setTimer, clearTimer, onChange, focus,
  });
  /** Часы вперёд; сработают таймеры, чей срок пришёл. */
  const tick = (ms) => {
    world.time += ms;
    for (const t of world.timers) {
      if (!t.cleared && !t.fired && t.at <= world.time) {
        t.fired = true;
        t.fn();
      }
    }
  };
  return { world, winMan, dock, openers, opened, wezterm, answers, logs, tick, setTimer, onChange };
}

/** Надписи клавиш кадра; пустая — ''. */
// Верхний ряд; клавиши 6 и 7 — в answers-deck.test.js.
const labels = (frame) => frame.keys.slice(0, 5).map(({ svg }) => [...svg.matchAll(/<text[^>]*>([^<]*)<\/text>/g)].map((m) => m[1]).join(' '));

describe('меню «ещё…»: открыть и закрыть', () => {
  it('без меню кадр прежний: без mode, на клавишах команды сессии', () => {
    const { answers } = setup();
    const frame = answers.frame();
    expect(frame.mode).toBeUndefined();
    expect(labels(frame)[0]).toBe('log');
  });

  it('«ещё» открывает меню сессии активного окна: пункты, mode menu, новая версия', () => {
    const { answers } = setup();
    const before = answers.frame().version;
    const { status, body } = answers.more();
    expect(status).toBe(200);
    expect(body.mode).toBe('menu');
    expect(body.version).not.toBe(before);
    expect(labels(body)).toEqual(['terminal', 'zed', 'explorer', 'agent', 'pr #94']);
    expect(answers.frame()).toEqual(body);
  });

  it('вторая «ещё» закрывает меню: главный экран, без mode, ещё одна версия', () => {
    const { answers } = setup();
    const opened = answers.more().body;
    const { status, body } = answers.more();
    expect(status).toBe(200);
    expect(body.mode).toBeUndefined();
    expect(body.version).not.toBe(opened.version);
    expect(labels(body)[0]).toBe('log');
  });

  it('открыть снова ту же сессию — снова новая версия', () => {
    const { answers } = setup();
    const versions = [answers.frame().version];
    for (let i = 0; i < 4; i++) versions.push(answers.more().body.version);
    expect(new Set(versions).size).toBe(versions.length);
  });

  it('сессии читаются один раз и только открытые, разово: без опроса закрытых по SMB', () => {
    const { answers, winMan } = setup();
    answers.more();
    expect(winMan.claudeWtSessions.mock.calls).toEqual([[{ openOnly: true, oneOff: true }]]);
  });

  it('пока меню открыто, окна и сессии не читаются на каждый кадр', () => {
    const { answers, winMan } = setup();
    answers.more();
    const reads = winMan.claudeWtWindowChoices.mock.calls.length + winMan.claudeWtSessions.mock.calls.length;
    for (let i = 0; i < 5; i++) answers.frame();
    expect(winMan.claudeWtWindowChoices.mock.calls.length + winMan.claudeWtSessions.mock.calls.length).toBe(reads);
    expect(winMan.getActiveWindowId).toHaveBeenCalledTimes(1);
  });

  it('активное окно не сессия — меню открывается с пустыми клавишами', () => {
    const { answers, world } = setup({ active: 20 });
    world.active = 20;
    const { body } = answers.more();
    expect(body.mode).toBe('menu');
    expect(body.keys.slice(0, 5).every(({ svg }) => !svg.includes('<text'))).toBe(true);
  });
});

describe('меню «ещё…»: возврат по таймауту', () => {
  it('через timeoutMs без нажатий — главный экран и новая версия', () => {
    const { answers, tick, setTimer } = setup();
    const menu = answers.more().body;
    expect(setTimer).toHaveBeenCalledWith(expect.any(Function), 10_000);
    tick(9_999);
    expect(answers.frame().version).toBe(menu.version);
    tick(1);
    const back = answers.frame();
    expect(back.mode).toBeUndefined();
    expect(back.version).not.toBe(menu.version);
  });

  it('закрытие по таймауту будит долгий опрос (onChange), открытие по нажатию — нет: его будит http', () => {
    const { answers, tick, onChange } = setup();
    answers.more();
    expect(onChange).not.toHaveBeenCalled();
    tick(10_000);
    expect(onChange).toHaveBeenCalledOnce();
  });

  it('таймер не держит процесс (unref) и один на меню: закрытие его снимает', () => {
    const { answers, world } = setup();
    answers.more();
    const [first] = world.timers;
    expect(first.unref).toHaveBeenCalled();
    answers.more();
    expect(first.cleared).toBe(true);
  });

  it('таймер прошлого меню не закрывает новое', () => {
    const { answers, tick } = setup();
    answers.more();
    tick(6_000);
    answers.more(); // закрыть
    answers.more(); // открыть снова
    tick(5_000); // срок первого прошёл, второго — нет
    expect(answers.frame().mode).toBe('menu');
  });

  it('нажатие по версии меню после таймаута — 409, ничего не открывается', async () => {
    const { answers, tick, opened } = setup();
    const menu = answers.more().body;
    tick(10_000);
    const res = await answers.press(1, menu.version);
    expect(res.status).toBe(409);
    expect(res.body.mode).toBeUndefined();
    expect(opened).toEqual([]);
  });
});

describe('меню «ещё…»: долгое нажатие на слоте', () => {
  it('открывает меню сессии слота, не трогая активное окно', () => {
    const { answers, dock, winMan } = setup();
    const { status, body } = answers.more({ slot: 2, version: 's1' });
    expect(status).toBe(200);
    expect(dock.resolveAt).toHaveBeenCalledWith(2, 's1');
    expect(body.mode).toBe('menu');
    // sess-other: codex-сессия без PR — pr пустой.
    expect(labels(body)).toEqual(['terminal', 'zed', 'explorer', 'agent', '']);
    expect(winMan.getActiveWindowId).not.toHaveBeenCalled();
  });

  it('пункт действует на сессию слота, даже если активно другое окно', async () => {
    const { answers, opened, world } = setup();
    world.active = 10; // окно sess-demo
    const menu = answers.more({ slot: 2, version: 's1' }).body;
    world.time += 1000;
    const res = await answers.press(1, menu.version);
    expect(res.status).toBe(200);
    expect(opened).toEqual([['terminal', '/home/u/projects/other']]);
  });

  it('старая версия слотов — 409, меню не открылось', () => {
    const { answers } = setup();
    const { status, body } = answers.more({ slot: 1, version: 'old' });
    expect(status).toBe(409);
    expect(body.mode).toBeUndefined();
    expect(answers.frame().mode).toBeUndefined();
  });

  it('без версии — тоже 409', () => {
    const { answers } = setup();
    expect(answers.more({ slot: 1 }).status).toBe(409);
  });

  it('слот вне доски — 400', () => {
    const { answers } = setup();
    expect(answers.more({ slot: 9, version: 's1' }).status).toBe(400);
  });

  it('пустой слот — меню с пустыми клавишами', () => {
    const { answers } = setup();
    const { body } = answers.more({ slot: 3, version: 's1' });
    expect(body.mode).toBe('menu');
    expect(labels(body)).toEqual(['', '', '', '', '']);
  });

  it('долгое нажатие при открытом меню заменяет его меню другой сессии', () => {
    const { answers } = setup();
    const first = answers.more().body;
    const { body } = answers.more({ slot: 2, version: 's1' });
    expect(body.mode).toBe('menu');
    expect(body.version).not.toBe(first.version);
    expect(labels(body)[4]).toBe('');
  });
});

describe('меню «ещё…»: пункты', () => {
  const pressItem = async (h, key) => {
    const menu = h.answers.more().body;
    h.world.time += 1000; // после паузы перехода
    const res = await h.answers.press(key, menu.version);
    const outcome = res.status === 200 ? (await h.answers.result(menu.version)).body : null;
    return { menu, res, outcome };
  };

  it.each([
    [1, 'terminal', '/home/u/projects/demo'],
    [2, 'zed', 'V:\\projects\\demo'],
    [3, 'explorer', 'V:\\projects\\demo'],
    [5, 'pr', PR],
  ])('клавиша %i — %s с целью %s, меню закрывается, результат sent', async (key, name, target) => {
    const h = setup();
    const { menu, res, outcome } = await pressItem(h, key);
    expect(res.status).toBe(200);
    expect(res.body.mode).toBeUndefined();
    expect(res.body.version).not.toBe(menu.version);
    expect(h.opened).toEqual([[name, target]]);
    expect(outcome).toEqual({ result: 'sent' });
  });

  it('пункт ничего не печатает в терминал', async () => {
    const h = setup();
    for (const key of [1, 2, 3, 5]) await pressItem(h, key);
    h.answers.more();
    h.world.time += 1000;
    const sub = (await h.answers.press(4, h.answers.frame().version)).body;
    h.world.time += 1000;
    await h.answers.press(1, sub.version);
    expect(h.wezterm.send).not.toHaveBeenCalled();
    expect(h.wezterm.list).not.toHaveBeenCalled();
    expect(h.wezterm.getText).not.toHaveBeenCalled();
  });

  it('открывашка отказала — refused с её причиной, в журнале предупреждение', async () => {
    const h = setup();
    h.world.open.terminal = { ok: false, reason: 'claudeWt: no terminal' };
    const { outcome } = await pressItem(h, 1);
    expect(outcome).toEqual({ result: 'refused', reason: 'claudeWt: no terminal' });
    expect(h.logs.some((l) => l.startsWith('warn:') && l.includes('terminal'))).toBe(true);
  });

  it('открывашка бросила — refused без текста исключения', async () => {
    const h = setup();
    h.openers.zed.mockRejectedValueOnce(new Error('C:\\secret\\path'));
    const { outcome } = await pressItem(h, 2);
    expect(outcome).toEqual({ result: 'refused', reason: 'не открылось' });
  });

  it('сессия без pr_url — клавиша pr пустая, нажатие на неё 409', async () => {
    const h = setup({ sessions: [{ id: 'sess-demo', cwd: '/home/u/projects/demo', pr_url: '', vendor: '' }] });
    const { menu, res } = await pressItem(h, 5);
    expect(menu.keys[4].svg).not.toContain('<text');
    expect(res.status).toBe(409);
    expect(h.opened).toEqual([]);
  });

  it('сессия без cwd — пустые все клавиши, кроме pr', () => {
    const h = setup({ sessions: [{ id: 'sess-demo', cwd: '', pr_url: PR, vendor: '' }] });
    h.winMan.claudeWtWindowChoices.mockReturnValue({ sessionId: 'sess-demo', title: 'demo', state: 'review', cwd: '' });
    const { body } = h.answers.more();
    expect(labels(body)).toEqual(['', '', '', '', 'pr #94']);
  });

  it('у пункта в SVG есть <text, у пустой клавиши — нет', () => {
    const h = setup({ sessions: [{ id: 'sess-demo', cwd: '/home/u/projects/demo', pr_url: '', vendor: '' }] });
    const { body } = h.answers.more();
    expect(body.keys.slice(0, 4).every(({ svg }) => svg.includes('<text'))).toBe(true);
    expect(body.keys[4].svg).not.toContain('<text');
  });

  it('нажатие сразу после открытия, в паузе перехода, — 409', async () => {
    const h = setup();
    const menu = h.answers.more().body;
    const res = await h.answers.press(1, menu.version);
    expect(res.status).toBe(409);
    expect(h.opened).toEqual([]);
  });

  it('второе нажатие по той же версии меню — 409: меню уже закрыто', async () => {
    const h = setup();
    const { menu } = await pressItem(h, 1);
    h.world.time += 1000;
    const again = await h.answers.press(2, menu.version);
    expect(again.status).toBe(409);
    expect(h.opened).toHaveLength(1);
  });
});

describe('меню «ещё…»: второй уровень «агент»', () => {
  /** Открыть меню и нажать «agent» (клавиша 4). */
  const openAgents = async (h, target) => {
    const menu = h.answers.more(target).body;
    h.world.time += 1000;
    const res = await h.answers.press(4, menu.version);
    return { menu, res };
  };

  it('«agent» открывает второй уровень: codex и agy, новая версия, ничего не открыто', async () => {
    const h = setup();
    const { menu, res } = await openAgents(h);
    expect(res.status).toBe(200);
    expect(res.body.mode).toBe('menu');
    expect(res.body.version).not.toBe(menu.version);
    // Без `queued`: плагин рисует клавиши и результата не спрашивает.
    expect(res.body.queued).toBeUndefined();
    expect(labels(res.body)).toEqual(['codex', 'agy', '', '', '']);
    expect(h.opened).toEqual([]);
  });

  it('пункт второго уровня открывает агента и закрывает меню', async () => {
    const h = setup();
    const { res: { body: sub } } = await openAgents(h);
    h.world.time += 1000;
    const res = await h.answers.press(2, sub.version);
    expect(res.status).toBe(200);
    expect(res.body.mode).toBeUndefined();
    expect(h.openers['open-agent']).toHaveBeenCalledWith(
      expect.objectContaining({ vendor: 'agy', target: '/home/u/projects/demo' }), expect.anything());
    expect((await h.answers.result(sub.version)).body).toEqual({ result: 'sent' });
  });

  it('у codex-сессии во втором уровне только agy', async () => {
    const h = setup();
    const { res } = await openAgents(h, { slot: 2, version: 's1' });
    expect(labels(res.body)).toEqual(['agy', '', '', '', '']);
  });

  it('второй уровень закрывается по timeoutMs, как меню «ещё», отсчёт заново', async () => {
    const h = setup();
    h.answers.more();
    h.tick(6_000);
    await h.answers.press(4, h.answers.frame().version);
    h.tick(9_999);
    expect(h.answers.frame().mode).toBe('menu');
    h.tick(1);
    expect(h.answers.frame().mode).toBeUndefined();
    expect(h.opened).toEqual([]);
  });

  it('нажатие сразу после перехода, в паузе, — 409', async () => {
    const h = setup();
    const { res: { body: sub } } = await openAgents(h);
    expect((await h.answers.press(1, sub.version)).status).toBe(409);
    expect(h.opened).toEqual([]);
  });
});

describe('меню «ещё…»: ответы и команды не проходят', () => {
  it('нажатие по версии главного экрана при открытом меню — 409, ничего не печатается', async () => {
    const { answers, wezterm, opened, world } = setup();
    const main = answers.frame();
    answers.more();
    world.time += 1000;
    const res = await answers.press(1, main.version);
    expect(res.status).toBe(409);
    expect(res.body.mode).toBe('menu');
    expect(wezterm.send).not.toHaveBeenCalled();
    expect(opened).toEqual([]);
  });

  it('после закрытия меню прежняя версия главного экрана тоже не срабатывает', async () => {
    const { answers, wezterm, world } = setup();
    const main = answers.frame();
    answers.more();
    answers.more();
    world.time += 1000;
    const res = await answers.press(1, main.version);
    expect(res.status).toBe(409);
    expect(wezterm.send).not.toHaveBeenCalled();
  });
});

describe('меню «ещё…» и средний ряд доски', () => {
  it('каждый переход меню сразу сообщает доске сессию меню; закрытие — null', () => {
    const { answers, dock, world, tick } = setup();
    dock.setMenuSession = vi.fn();
    answers.more();
    expect(dock.setMenuSession).toHaveBeenLastCalledWith('sess-demo', expect.any(Number));
    answers.more();
    expect(dock.setMenuSession).toHaveBeenLastCalledWith(null, undefined);

    answers.more({ slot: 2, version: 's1' });
    expect(dock.setMenuSession).toHaveBeenLastCalledWith('sess-other', expect.any(Number));
    tick(world.timers.at(-1).at - world.time);
    expect(dock.setMenuSession).toHaveBeenLastCalledWith(null, undefined);
  });

  it('экран скиллов среднего ряда не меняет', () => {
    const { answers, dock, winMan } = setup();
    dock.setMenuSession = vi.fn();
    winMan.claudeWtWindowChoices.mockReturnValue({
      sessionId: 'sess-demo', title: 'demo', state: 'active', cwd: '/home/u/projects/demo',
      commands: [{ label: 'log', text: '/worklog' }],
    });
    answers.more();
    expect(answers.frame().mode).toBe('menu');
    expect(dock.setMenuSession).toHaveBeenLastCalledWith(null, expect.any(Number));
  });

  it('leaveMenu закрывает меню и будит долгий опрос; экран скиллов не трогает', () => {
    const { answers, onChange, winMan } = setup();
    answers.more();
    answers.leaveMenu('тест');
    expect(answers.frame().mode).toBeUndefined();
    expect(onChange).toHaveBeenCalledTimes(1);

    winMan.claudeWtWindowChoices.mockReturnValue({
      sessionId: 'sess-demo', title: 'demo', state: 'active', cwd: '/home/u/projects/demo',
      commands: [{ label: 'log', text: '/worklog' }],
    });
    answers.more();
    answers.leaveMenu('тест');
    expect(answers.frame().mode).toBe('menu');
    expect(onChange).toHaveBeenCalledTimes(1);
  });
});

describe('меню «ещё…»: show у сессии с окном', () => {
  const open = () => {
    const focus = vi.fn(async () => ({ ok: true }));
    const ctx = setup({ focus, sessions: [{ id: 'sess-demo', cwd: '/home/u/projects/demo', open: true, windowId: 10 }] });
    const menu = ctx.answers.more().body;
    ctx.world.time += 1000;
    return { ...ctx, menu, focus };
  };

  it('нажатие поднимает окно тем же focus, что «Ждёт меня»', async () => {
    const { answers, menu, focus, opened } = open();
    expect(labels(menu)[0]).toBe('show');
    expect((await answers.press(1, menu.version)).status).toBe(200);
    expect((await answers.result(menu.version)).body).toEqual({ result: 'sent' });
    expect(focus).toHaveBeenCalledWith('sess-demo');
    expect(opened).toEqual([]);
  });

  it('удержание — прежний terminal', async () => {
    const { answers, menu, focus, opened } = open();
    await answers.press(1, menu.version, { hold: true });
    expect(opened).toEqual([['terminal', '/home/u/projects/demo']]);
    expect(focus).not.toHaveBeenCalled();
  });
});
