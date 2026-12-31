// src/claude-wt/dock/slots.test.js
import { describe, it, expect, vi } from 'vitest';
import { createDock } from './slots.js';
import { BG_CACHE } from './render.js';
import { buildSessionList } from '../view-helpers.js';
import { normalizeProgress, settleStale } from '../progress-helpers.js';
import { slotStatus } from '../ha/session-slots.js';

const session = (over = {}) => ({
  id: 'aaa',
  title: 'alpha',
  cwd: '/home/popstas/projects/js/alpha',
  open: true,
  agentState: 'active',
  agentContextPct: 10,
  lastActivity: 100,
  ...over,
});

function fakeWinMan(sessions, extra = {}) {
  const calls = { count: 0 };
  return {
    calls,
    claudeWtSessions() {
      calls.count += 1;
      return { ok: true, sessions, ...extra };
    },
  };
}

const CONFIG = { streamdock: { enabled: true, slots: 3, interval: 10 } };

describe('createDock', () => {
  it('блока streamdock нет — доски нет вовсе', () => {
    // Роуты заводятся по наличию доски: без блока в конфиге сервер о них не
    // должен знать, а не отвечать пустыми картинками.
    expect(createDock({ winMan: fakeWinMan([]), config: {}, log: () => {} })).toBe(null);
    expect(createDock({ winMan: fakeWinMan([]), config: { streamdock: { enabled: false } }, log: () => {} })).toBe(null);
  });

  it('пороги цвета кольца берутся из streamdock.contextLevels', () => {
    const color = (contextLevels, pct = 17) => createDock({
      winMan: fakeWinMan([session({ agentContextPct: pct })]),
      config: { streamdock: { ...CONFIG.streamdock, contextLevels } },
      log: () => {},
    }).svg(1).match(/ stroke="(#[0-9a-f]{6})"/)[1];
    const [GRAY, WHITE, YELLOW, ORANGE] = ['#7d838c', '#e6e6e6', '#dfd94f', '#db6d28'];

    expect(color({ bright: 10, warn: 17, hot: 30 })).toBe(YELLOW);
    expect(color({ bright: 5, warn: 10, hot: '15' })).toBe(ORANGE);
    expect(color({ bright: 0 })).toBe(GRAY);
    // Мусор — умолчание, и только у своего порога.
    for (const bad of [undefined, null, 'abc', [], 7]) expect(color(bad)).toBe(WHITE);
    for (const bad of [null, '', ' ', true, [], 'abc', -1, 101, NaN]) {
      expect(color({ bright: bad }), String(bad)).toBe(WHITE);
      expect(color({ bright: bad, warn: 17 }), String(bad)).toBe(YELLOW);
    }
  });

  it('пороги токенов берутся из streamdock.contextTokenLevels, мусор — умолчание своего порога', () => {
    const color = (contextTokenLevels, tokens = 120000) => createDock({
      winMan: fakeWinMan([session({ agentContextPct: 1, agentContextTokens: tokens })]),
      config: { streamdock: { ...CONFIG.streamdock, contextTokenLevels } },
      log: () => {},
    }).svg(1).match(/ stroke="(#[0-9a-f]{6})"/)[1];
    const [GRAY, WHITE, YELLOW, ORANGE] = ['#7d838c', '#e6e6e6', '#dfd94f', '#db6d28'];

    expect(color(undefined, 160000)).toBe(WHITE);
    expect(color({ warn: 100 })).toBe(YELLOW);
    expect(color({ bright: 50, warn: 80, hot: '100' })).toBe(ORANGE);
    expect(color({ bright: 0, warn: 0, hot: 0 })).toBe(GRAY);
    for (const bad of [null, '', ' ', true, [], 'abc', -1, NaN]) {
      expect(color({ bright: bad }, 160000), String(bad)).toBe(WHITE);
      expect(color({ bright: bad, warn: 100 }, 120000), String(bad)).toBe(YELLOW);
    }
  });

  it('снимок живёт свой интервал и не перечитывает дамп на каждую кнопку', () => {
    // Пять кнопок опрашивают картинку каждая по своему таймеру; чтение дампа
    // на каждый запрос означало бы пять чтений сетевого диска подряд.
    let now = 1000;
    const winMan = fakeWinMan([session()]);
    const dock = createDock({ winMan, config: CONFIG, log: () => {}, now: () => now });

    dock.slots();
    dock.slots();
    expect(winMan.calls.count).toBe(1);

    now += 9999;
    dock.slots();
    expect(winMan.calls.count).toBe(1);

    now += 2;
    dock.slots();
    expect(winMan.calls.count).toBe(2);
  });

  it('нажатие не перечитывает протухший снимок — кнопка значит то, что на ней нарисовано', () => {
    // Кнопку жмут не в момент отрисовки: к нажатию срок годности снимка обычно
    // уже истёк. Перечитай его resolve — и при `sort: recent` (умолчание)
    // порядок пересобрала бы любая активность между картинкой и пальцем:
    // поднялось бы соседнее окно, молча.
    let now = 1000;
    const sessions = [session({ id: 'first', title: 'first', lastActivity: 200 })];
    const winMan = fakeWinMan(sessions);
    const dock = createDock({ winMan, config: CONFIG, log: () => {}, now: () => now });

    expect(dock.svg(1)).toContain('first'); // доска нарисовала кнопку этим снимком
    sessions.unshift(session({ id: 'second', title: 'second', lastActivity: 300 }));

    now += 20000; // снимок протух, порядок сессий изменился
    expect(dock.resolve(1)).toEqual({ id: 'first' });
    expect(winMan.calls.count).toBe(1); // и дамп ради нажатия не читался

    // Новую сессию кнопка назовёт только после того, как её перерисуют.
    expect(dock.svg(1)).toContain('second');
    expect(dock.resolve(1)).toEqual({ id: 'second' });
  });

  it('снимка не было ни разу — нажатие строит его само, а не отвечает пустотой', () => {
    // Обратная сторона правила выше: до первой отданной картинки показывать
    // нечего, и отказ был бы мёртвой кнопкой на свежезапущенной службе.
    const winMan = fakeWinMan([session({ id: 'only' })]);
    const dock = createDock({ winMan, config: CONFIG, log: () => {} });
    expect(dock.resolve(1)).toEqual({ id: 'only' });
    expect(winMan.calls.count).toBe(1);
  });

  it('пустой слот — не ошибка, а пустая кнопка', () => {
    const dock = createDock({ winMan: fakeWinMan([]), config: CONFIG, log: () => {} });
    expect(dock.resolve(2)).toEqual({ empty: true });
    expect(dock.svg(2)).toContain('#141416');
  });

  it('дочерние сессии на доску не попадают, их места занимают следующие', () => {
    const winMan = fakeWinMan([
      session({ id: 'kid', title: 'kid', lastActivity: 400 }),
      session({ id: 'head', title: 'head', lastActivity: 300 }),
      // Coord — ребёнок head, хотя у неё есть свои дети.
      session({ id: 'coord', title: 'coord', lastActivity: 200 }),
      session({ id: 'single', title: 'single', lastActivity: 100 }),
    ]);
    const childIds = () => new Set(['kid', 'coord']);
    const dock = createDock({ winMan, config: CONFIG, log: () => {}, childIds });

    expect(dock.slots().map((s) => s.id)).toEqual(['head', 'single', '']);
    const { version } = dock.frame();
    expect(dock.resolveAt(1, version)).toEqual({ id: 'head' });
    expect(dock.resolveAt(3, version)).toEqual({ empty: true });
  });

  it('ждущие — из того же снимка, по всем сессиям, без новой сборки', () => {
    let now = 1000;
    const winMan = fakeWinMan([
      session({ id: 'seen', title: 'seen', agentState: 'review', agentSeen: true, windowId: 1, lastActivity: 10 }),
      session({ id: 'kid', title: 'kid', agentState: 'review', windowId: 2, lastActivity: 20 }),
      session({ id: 'late', title: 'late', agentState: 'review', windowId: 3, lastActivity: 50 }),
      session({ id: 'ask', title: 'ask', agentState: 'question', windowId: 4, lastActivity: 30 }),
      session({ id: 'w1', title: 'w1', windowId: 5 }),
      session({ id: 'w2', title: 'w2', windowId: 6 }),
      session({ id: 'dim', title: 'dim', agentState: 'review', windowId: 7, lastActivity: 5 }),
      session({ id: 'dimask', title: 'dimask', agentState: 'question', windowId: 8, lastActivity: 40 }),
    ]);
    const dock = createDock({
      winMan, config: CONFIG, log: () => {}, now: () => now, childIds: () => new Set(['kid']),
      dimmedIds: () => new Set(['dim', 'dimask']),
    });
    // Снимка ещё не было — пусто, и сборки это не вызывает.
    expect(dock.waiting()).toEqual([]);
    expect(winMan.calls.count).toBe(0);
    dock.frame();
    // `late` вне трёх слотов (их заняли работающие и вопрос), но ждёт.
    expect(dock.waiting().map((w) => w.id)).toEqual(['ask', 'dimask', 'late']);
    expect(dock.waiting()[0]).toEqual({ id: 'ask', label: 'ask', at: 30 });
    now += 60000;
    dock.waiting();
    expect(winMan.calls.count).toBe(1);
  });

  it('список детей читается вместе со снимком, а не на каждую кнопку', () => {
    let now = 1000;
    let reads = 0;
    const childIds = () => { reads += 1; return new Set(); };
    const dock = createDock({ winMan: fakeWinMan([session()]), config: CONFIG, log: () => {}, now: () => now, childIds });
    dock.svg(1);
    dock.svg(2);
    expect(reads).toBe(1);
    now += 10001;
    dock.svg(1);
    expect(reads).toBe(2);
  });

  it('hideChildren: false — дети на доске', () => {
    const winMan = fakeWinMan([
      session({ id: 'kid', title: 'kid', lastActivity: 400 }),
      session({ id: 'head', title: 'head', lastActivity: 300 }),
    ]);
    const childIds = vi.fn(() => new Set(['kid']));
    const ids = (hideChildren) => createDock({
      winMan, config: { streamdock: { ...CONFIG.streamdock, hideChildren } }, log: () => {}, childIds,
    }).slots().map((s) => s.id);

    expect(ids(false)).toEqual(['kid', 'head', '']);
    expect(ids(true)).toEqual(['head', '', '']);
    expect(ids(undefined)).toEqual(['head', '', '']);
  });

  it('погашенных сессий на доске нет, место занимает следующая; hideDimmed: false их возвращает', () => {
    const winMan = fakeWinMan([
      session({ id: 'dim', title: 'dim', lastActivity: 400 }),
      session({ id: 'bright', title: 'bright', lastActivity: 300 }),
    ]);
    const dimmedIds = vi.fn(() => new Set(['dim']));
    const ids = (hideDimmed) => createDock({
      winMan, config: { streamdock: { ...CONFIG.streamdock, hideDimmed } }, log: () => {}, dimmedIds,
    }).slots().map((s) => s.id);

    expect(ids(false)).toEqual(['dim', 'bright', '']);
    expect(ids(true)).toEqual(['bright', '', '']);
    expect(ids(undefined)).toEqual(['bright', '', '']);
  });

  describe('тихий конец хода — как на панели задач', () => {
    // Через настоящий список сессий, а не через готовые поля: доска и панель
    // задач разошлись как раз из-за того, что полей тихого хода в нём не было.
    const FOCUSED = 1000;
    const listed = (agent, slot = {}) => buildSessionList({
      slots: { aaa: { titles: ['alpha'], cwd: '/x/alpha', focusedAt: FOCUSED, ...slot } },
      openMap: new Map([['aaa', 1]]),
      mons: [],
      progress: { aaa: normalizeProgress({ state: 'review', event: 'stop', ...agent }) },
    });
    const boardStatus = (sessions) => createDock({ winMan: fakeWinMan(sessions), config: CONFIG, log: () => {} })
      .slots()[0].status;
    // Ход от человека окончен и просмотрен, после него закончился тихий ход.
    const quiet = { updated: FOCUSED + 88, quiet: true, loudAt: FOCUSED - 7 };

    it('итог для человека просмотрен — сессия прочитана', () => {
      expect(boardStatus(listed(quiet))).toBe('idle');
      expect(boardStatus(listed({ ...quiet, state: 'idle', event: 'attention' }))).toBe('idle');
    });

    it('обычный ход, непросмотренный итог и «непросмотрено» тихим ходом не гасятся', () => {
      expect(boardStatus(listed({ ...quiet, quiet: false }))).toBe('review');
      expect(boardStatus(listed({ ...quiet, loudAt: FOCUSED + 5 }))).toBe('review');
      expect(boardStatus(listed(quiet, { unreadAt: FOCUSED + 10 }))).toBe('review');
      expect(boardStatus(listed({ ...quiet, state: 'question', event: 'attention' }))).toBe('question');
    });

    it('панель openHASP и Home Assistant показывают сессию как раньше', () => {
      const sessions = listed(quiet);
      boardStatus(sessions);
      expect(sessions[0].agentSeen).toBe(false);
      expect(slotStatus(sessions[0])).toBe('review');
    });
  });

  describe('метки в кольце', () => {
    // Тоже через настоящий список сессий: признаки собираются в нём.
    const CHOICES = { id: 'c1', questions: [{ n: 1, options: ['a', 'b'] }], marks: ['придуманнаястрокаответа'] };
    const asking = { state: 'review', event: 'stop', updated: 100, choices: CHOICES };
    const listed = (own, { shell = false, deploy = false, open = true, child = null } = {}) => buildSessionList({
      slots: { aaa: { titles: ['alpha'], cwd: '/x/alpha' } },
      openMap: new Map(open ? [['aaa', 1]] : []),
      mons: [],
      progress: { aaa: normalizeProgress(own), ...(child && { kid: normalizeProgress(child) }) },
      agents: child ? { aaa: [{ id: 'kid' }] } : {},
      shells: new Set(shell ? ['aaa'] : []),
      deploys: deploy ? { aaa: [{ target: 'nb:ccfzf-picker', branch: 'b', pr: null, since: 's' }] } : {},
    });
    const frameOf = (sessions, over = {}) => createDock({
      winMan: fakeWinMan(sessions), config: { streamdock: { ...CONFIG.streamdock, ...over } }, log: () => {},
    }).frame();
    const mark = (...args) => frameOf(...args).slots[0].svg.match(/<text x="109"[^>]*>([^<]*)</)?.[1] ?? '';

    it('«?» — в review и idle с вопросами, и просмотренная сессия его не теряет', () => {
      expect(mark(listed(asking))).toBe('?');
      expect(mark(listed({ ...asking, state: 'idle', event: 'attention' }))).toBe('?');
      expect(mark(listed(asking).map((s) => ({ ...s, agentSeen: true })))).toBe('?');
      expect(mark(listed({ ...asking, choices: null }))).toBe('');
    });

    it('агент работает или стоит на своём вопросе — знака нет', () => {
      expect(mark(listed({ ...asking, state: 'active' }))).toBe('');
      expect(mark(listed({ ...asking, state: 'question' }))).toBe('');
    });

    it('«>» — фоновая команда, но вопрос важнее', () => {
      expect(mark(listed({ ...asking, choices: null }, { shell: true }))).toBe('&gt;');
      expect(mark(listed(asking, { shell: true }))).toBe('?');
    });

    it('«↑» — держит цель выкатки: важнее «>», но не «?»', () => {
      const plain = { ...asking, choices: null };
      expect(mark(listed(plain, { deploy: true }))).toBe('↑');
      expect(mark(listed(plain, { deploy: true, shell: true }))).toBe('↑');
      expect(mark(listed(asking, { deploy: true }))).toBe('?');
      expect(frameOf(listed(plain, { deploy: true })).slots[0].svg).toContain('fill="#c2185b"');
      expect(frameOf(listed(plain)).slots[0].svg).not.toContain('#c2185b');
    });

    it('вопросы берутся у самой сессии, а не у фонового агента', () => {
      // Кнопки ответов читают запись самой сессии: вопросы агента им не видны,
      // а её собственные видны и при более свежем агенте.
      const plain = { ...asking, choices: null };
      expect(mark(listed(plain, { child: { ...asking, updated: 200 } }))).toBe('');
      const rows = listed(asking, { child: { ...plain, state: 'active', updated: 200 } });
      expect(rows[0]).toMatchObject({ agentSessionId: 'kid', agentState: 'active' });
      expect(mark(rows)).toBe('?');
    });

    it('у закрытой сессии «?» нет: отвечать негде', () => {
      expect(mark(listed(asking, { open: false }), { openOnly: false })).toBe('');
    });

    it('метка меняет версию снимка, но не цвет фона', () => {
      const plain = { ...asking, choices: null };
      const frames = [listed(plain), listed(asking), listed(plain, { shell: true })].map((s) => frameOf(s));
      expect(new Set(frames.map((f) => f.version)).size).toBe(3);
      expect(new Set(frames.map((f) => f.slots[0].svg.match(/<rect[^>]*fill="([^"]*)"/)[1])).size).toBe(1);
      expect(frameOf(listed(asking, { shell: true })).version).toBe(frames[1].version);
    });

    it('текст вопросов и признаки наружу не уходят: только номер и картинка', () => {
      const rows = listed(asking, { shell: true });
      expect(JSON.stringify(rows)).not.toContain(CHOICES.marks[0]);
      const frame = frameOf(rows);
      expect(Object.keys(frame)).toEqual(['version', 'slots']);
      for (const s of frame.slots) expect(Object.keys(s)).toEqual(['slot', 'svg']);
    });
  });

  describe('работа потомков', () => {
    // Тоже через настоящий список сессий: признак собирается в нём.
    const FOCUSED = 1000;
    const [CHILDREN, IDLE, ACTIVE, QUESTION, REVIEW] = ['#0b7a75', '#3a3a3e', '#2e7d32', '#7e6d1c', '#b06a35'];
    const CHOICES = { id: 'c1', questions: [{ n: 1, options: ['a', 'b'] }], marks: ['придуманнаястрокаответа'] };
    const COMPACT = { state: 'idle', event: 'compact', updated: FOCUSED };
    const SEEN = { updated: FOCUSED - 10 };
    const UNSEEN = { updated: FOCUSED + 10 };
    // Записи проходят settleStale, как в loadProgress. `age` — сколько секунд
    // прошло с FOCUSED; запись ребёнка всегда свежая, иначе отсекло бы и его.
    const listed = (head = COMPACT, kid = { state: 'active', event: 'tool-done' }, age = 0) => buildSessionList({
      slots: {
        head: { titles: ['head'], cwd: '/x/alpha', focusedAt: FOCUSED },
        kid: { titles: ['kid'], cwd: '/x/alpha' },
      },
      openMap: new Map([['head', 1], ['kid', 2]]),
      mons: [],
      progress: {
        head: settleStale(normalizeProgress(head), FOCUSED + age),
        kid: settleStale(normalizeProgress({ updated: FOCUSED + age, ...kid }), FOCUSED + age),
      },
      heads: { kid: 'head' },
    });
    const dockOf = (sessions, over = {}) => createDock({
      winMan: fakeWinMan(sessions), config: CONFIG, log: () => {}, ...over,
    });
    const headSvg = (dock) => dock.svg(dock.slots().find((s) => s.id === 'head').slot);
    const bg = (svg) => svg.match(/<rect[^>]*fill="(#[0-9a-f]{6})"/)[1];
    const headBg = (head) => bg(headSvg(dockOf(listed(head))));
    const attention = { state: 'idle', event: 'attention' };
    const review = { state: 'review', event: 'stop' };
    const question = { state: 'question', event: 'attention' };

    it('head, которому делать нечего, — цвета морской волны', () => {
      expect(headBg(COMPACT)).toBe(CHILDREN);
      expect(headBg({ ...review, ...SEEN })).toBe(CHILDREN);
      // Итог для человека просмотрен, после него закончился тихий ход.
      expect(headBg({ ...attention, updated: FOCUSED + 88, quiet: true, loudAt: FOCUSED - 7 })).toBe(CHILDREN);
    });

    it('непросмотренный итог, вопрос и своя работа важнее', () => {
      expect(headBg({ ...review, ...UNSEEN })).toBe(REVIEW);
      expect(headBg({ ...attention, ...UNSEEN })).toBe(REVIEW);
      expect(headBg({ ...question, ...UNSEEN })).toBe(QUESTION);
      expect(headBg({ state: 'active', event: 'tool-done', ...UNSEEN })).toBe(ACTIVE);
      // Признака нет и у самого слота, не только в картинке.
      const flag = (head) => dockOf(listed(head)).slots().find((s) => s.id === 'head').childrenActive;
      expect([COMPACT, { ...review, ...UNSEEN }, { state: 'active', ...UNSEEN }].map(flag)).toEqual([true, false, false]);
    });

    it('просмотренный вопрос и «?» остаются серыми: head ждёт человека', () => {
      expect(headBg({ ...question, ...SEEN })).toBe(IDLE);
      expect(headBg({ ...review, ...SEEN, choices: CHOICES })).toBe(IDLE);
    });

    it('открытый вопрос остаётся серым и после settleStale', () => {
      // Вопрос открыт, а состояние `active`: через 30 минут молчания settleStale
      // делает из него idle, а `question` остаётся.
      const active = { state: 'active', event: 'tool-done', updated: FOCUSED };
      const after = (head, age) => bg(headSvg(dockOf(listed(head, undefined, age))));
      const asking = { ...active, question: 'Какой вариант?' };
      expect(after(asking, 10)).toBe(ACTIVE);
      expect(after(active, 1801)).toBe(CHILDREN);
      expect(after(asking, 1801)).toBe(IDLE);
    });

    it('ребёнок скрыт с доски — цвет всё равно есть', () => {
      for (const over of [{ childIds: () => new Set(['kid']) }, { dimmedIds: () => new Set(['kid']) }]) {
        const dock = dockOf(listed(), over);
        expect(dock.slots().map((s) => s.id)).toEqual(['head', '', '']);
        expect(bg(headSvg(dock))).toBe(CHILDREN);
      }
    });

    it('ребёнок закончил — карточка снова серая, и версия кадра другая', () => {
      let now = 1000;
      let sessions = listed();
      const dock = createDock({
        winMan: { claudeWtSessions: () => ({ ok: true, sessions }) },
        config: CONFIG, log: () => {}, now: () => now, childIds: () => new Set(['kid']),
      });
      // Ребёнок скрыт: версию меняет только карточка head.
      expect(dock.slots().map((s) => s.id)).toEqual(['head', '', '']);
      const before = { svg: headSvg(dock), version: dock.frame().version };
      expect(bg(before.svg)).toBe(CHILDREN);

      sessions = listed(COMPACT, review);
      now += 10001;
      expect(dock.slots().map((s) => s.id)).toEqual(['head', '', '']);
      expect(headSvg(dock)).not.toBe(before.svg);
      expect(bg(headSvg(dock))).toBe(IDLE);
      expect(dock.frame().version).not.toBe(before.version);
    });

    it('признак наружу не уходит: только номер и картинка', () => {
      const dock = dockOf(listed());
      const frame = dock.frame();
      expect(bg(headSvg(dock))).toBe(CHILDREN);
      expect(Object.keys(frame)).toEqual(['version', 'slots']);
      for (const s of frame.slots) expect(Object.keys(s)).toEqual(['slot', 'svg']);
    });
  });

  it('номер вне диапазона — null у обеих дорог', () => {
    // Это опечатка в настройке кнопки, и молчать о ней нельзя: сервер отвечает
    // на null четырёхсотчетвёркой.
    const dock = createDock({ winMan: fakeWinMan([session()]), config: CONFIG, log: () => {} });
    expect(dock.svg(0)).toBe(null);
    expect(dock.svg(4)).toBe(null);
    expect(dock.resolve(4)).toBe(null);
    expect(dock.count).toBe(3);
  });

  it('дамп не прочитался — держим прежний снимок, а не гасим кнопки', () => {
    let ok = true;
    const winMan = { claudeWtSessions: () => (ok ? { ok: true, sessions: [session()] } : { ok: false, reason: 'нет файла' }) };
    let now = 1000;
    const logged = [];
    const dock = createDock({ winMan, config: CONFIG, log: (m, lvl) => logged.push(lvl), now: () => now });

    expect(dock.resolve(1)).toEqual({ id: 'aaa' });
    ok = false;
    now += 20000;
    // Перечитывает снимок тот, кто рисует: resolve сроку годности не подчиняется.
    dock.svg(1);
    expect(dock.resolve(1)).toEqual({ id: 'aaa' });
    expect(logged).toContain('error');
  });

  it('при openOnly (умолчание) состояние агента просится только у открытых сессий', () => {
    // Полный список читает state.json и meta.json на каждый слот с сетевого
    // диска: на nb это ~21 секунда занятой службы на каждый запрос картинки.
    const winMan = fakeWinMan([session()]);
    const calls = [];
    const claudeWtSessions = winMan.claudeWtSessions;
    winMan.claudeWtSessions = (opts) => { calls.push(opts); return claudeWtSessions(); };
    createDock({ winMan, config: CONFIG, log: () => {} }).slots();
    expect(calls).toEqual([{ openOnly: true }]);
  });

  it('openOnly: false — состояние читается у всех сессий', () => {
    const winMan = fakeWinMan([session()]);
    const calls = [];
    const claudeWtSessions = winMan.claudeWtSessions;
    winMan.claudeWtSessions = (opts) => { calls.push(opts); return claudeWtSessions(); };
    createDock({ winMan, config: { streamdock: { enabled: true, openOnly: false } }, log: () => {} }).slots();
    expect(calls).toEqual([{ openOnly: false }]);
  });

  it('закрытые сессии в слоты не идут, пока openOnly не снят', () => {
    const winMan = fakeWinMan([session({ id: 'dead', open: false }), session({ id: 'live' })]);
    const dock = createDock({ winMan, config: CONFIG, log: () => {} });
    expect(dock.resolve(1)).toEqual({ id: 'live' });
    expect(dock.resolve(2)).toEqual({ empty: true });
  });

  it('без явных ключей в блоке — умолчания 5 слотов, 3 секунды и порядок recent', () => {
    let now = 1000;
    const sessions = [
      session({ id: 'old', title: 'old', lastActivity: 100 }),
      session({ id: 'new', title: 'new', lastActivity: 200 }),
    ];
    const winMan = fakeWinMan(sessions);
    const dock = createDock({ winMan, config: { streamdock: { enabled: true } }, log: () => {}, now: () => now });

    expect(dock.count).toBe(5);
    // recent ставит в первый слот самую свежую по lastActivity сессию.
    expect(dock.resolve(1)).toEqual({ id: 'new' });
    expect(winMan.calls.count).toBe(1);

    // Срок годности спрашивают у рисующей дороги: resolve() снимок не двигает.
    now += 2999;
    dock.slots();
    expect(winMan.calls.count).toBe(1); // снимок ещё не протух — умолчание 3 секунды, а не 0

    now += 2;
    dock.slots();
    expect(winMan.calls.count).toBe(2);
  });

  it('sessionsSort — алиас для sort, скопированный из блока homeassistant, должен работать так же', () => {
    // Порядок различает alpha/bravo не по алфавиту 'name', а по lastActivity
    // 'recent' (умолчание) — иначе алиас не отличить от того, что сработало бы
    // и без него.
    const sessions = [
      session({ id: 'alpha-session', title: 'alpha', lastActivity: 100 }),
      session({ id: 'bravo-session', title: 'bravo', lastActivity: 200 }),
    ];
    const winMan = fakeWinMan(sessions);
    const dock = createDock({
      winMan,
      config: { streamdock: { enabled: true, sessionsSort: 'name' } },
      log: () => {},
    });
    expect(dock.resolve(1)).toEqual({ id: 'alpha-session' });
  });

  it('sort и sessionsSort заданы одновременно — побеждает sort', () => {
    const sessions = [
      session({ id: 'alpha-session', title: 'alpha', lastActivity: 100 }),
      session({ id: 'bravo-session', title: 'bravo', lastActivity: 200 }),
    ];
    const winMan = fakeWinMan(sessions);
    const dock = createDock({
      winMan,
      config: { streamdock: { enabled: true, sort: 'recent', sessionsSort: 'name' } },
      log: () => {},
    });
    // sort='recent' обязан перебить sessionsSort='name': в первом слоте — самая
    // свежая сессия, а не первая по алфавиту.
    expect(dock.resolve(1)).toEqual({ id: 'bravo-session' });
  });

  it('interval: 0 — снимок перечитывается на каждом обращении, а не единожды', () => {
    // Явный ноль — это «каждый раз заново», а не «интервал не задан»: `||`
    // спутал бы его с умолчанием в 3 секунды.
    const winMan = fakeWinMan([session()]);
    const dock = createDock({ winMan, config: { streamdock: { enabled: true, slots: 3, interval: 0 } }, log: () => {} });
    dock.slots();
    dock.slots();
    expect(winMan.calls.count).toBe(2);
  });

  it('slots: 0 — честный ноль, доска фактически выключена, а не умолчание', () => {
    const dock = createDock({ winMan: fakeWinMan([session()]), config: { streamdock: { enabled: true, slots: 0 } }, log: () => {} });
    expect(dock.count).toBe(0);
    expect(dock.resolve(1)).toBe(null);
    expect(dock.svg(1)).toBe(null);
  });

  it('мусорное или отрицательное значение slots — откатывается к умолчанию 5', () => {
    expect(createDock({ winMan: fakeWinMan([]), config: { streamdock: { enabled: true, slots: 'abc' } }, log: () => {} }).count).toBe(5);
    expect(createDock({ winMan: fakeWinMan([]), config: { streamdock: { enabled: true, slots: -1 } }, log: () => {} }).count).toBe(5);
  });

  it('дробное значение slots усекается до целого, а не проходит наружу как есть', () => {
    expect(createDock({ winMan: fakeWinMan([]), config: { streamdock: { enabled: true, slots: 3.7 } }, log: () => {} }).count).toBe(3);
  });

  describe('выдача всех слотов и версия', () => {
    // Снимок с управляемым составом сессий и часами: каждый reorder() — новый
    // снимок к следующему обращению.
    function setup(initial) {
      let now = 1000;
      let sessions = initial;
      const winMan = { claudeWtSessions: () => ({ ok: true, sessions }) };
      const dock = createDock({ winMan, config: CONFIG, log: () => {}, now: () => now });
      return { dock, show: (next) => { sessions = next; now += 20000; } };
    }
    const one = (id, title = id) => [session({ id, title })];

    it('frame отдаёт картинки всех слотов, и они те же, что у slot/N.svg', () => {
      const { dock } = setup(one('first'));
      const frame = dock.frame();
      expect(frame.slots.map((s) => s.slot)).toEqual([1, 2, 3]);
      for (const s of frame.slots) {
        expect(Object.keys(s)).toEqual(['slot', 'svg']);
        expect(s.svg).toBe(dock.svg(s.slot));
      }
      expect(JSON.stringify(frame)).not.toContain('"first"');
    });

    it('версия не меняется, пока не изменилось содержимое, и меняется вместе с ним', () => {
      const { dock, show } = setup(one('first'));
      const before = dock.frame().version;
      show(one('first'));
      expect(dock.frame().version).toBe(before);
      show([session({ id: 'first', title: 'first', agentState: 'question' })]);
      expect(dock.frame().version).not.toBe(before);
    });

    it('одинаковые картинки разных сессий — разные версии', () => {
      // Иначе нажатие после подмены ушло бы в другую сессию.
      const { dock, show } = setup(one('first', 'same'));
      const a = dock.frame();
      show(one('second', 'same'));
      const b = dock.frame();
      expect(b.slots).toEqual(a.slots);
      expect(b.version).not.toBe(a.version);
    });

    it('нажатие по прошлой версии после смены порядка — нарисованная сессия', () => {
      const { dock, show } = setup(one('first'));
      const { version } = dock.frame();
      show(one('second'));
      dock.frame();
      expect(dock.resolveAt(1, version)).toEqual({ id: 'first' });
      expect(dock.resolveAt(2, version)).toEqual({ empty: true });
      expect(dock.resolveAt(9, version)).toBe(null);
      // Без версии — как прежде, по последнему снимку.
      expect(dock.resolve(1)).toEqual({ id: 'second' });
    });

    it('хранятся три отданные версии, вытесненная и чужая — stale', () => {
      const { dock, show } = setup(one('s1'));
      const versions = [dock.frame().version];
      for (const id of ['s2', 's3', 's4']) {
        show(one(id));
        versions.push(dock.frame().version);
      }
      expect(dock.resolveAt(1, versions[0])).toEqual({ stale: true });
      expect(dock.resolveAt(1, versions[1])).toEqual({ id: 's2' });
      expect(dock.resolveAt(1, versions[3])).toEqual({ id: 's4' });
      expect(dock.resolveAt(1, 'нет такой')).toEqual({ stale: true });
      expect(dock.resolveAt(1, '')).toEqual({ stale: true });
    });

    it('повторно отданная версия снова самая свежая', () => {
      // A, B, A, C, D: на экране была A позже B — вытесняется B.
      const { dock, show } = setup(one('A'));
      const a = dock.frame().version;
      show(one('B'));
      const b = dock.frame().version;
      for (const id of ['A', 'C', 'D']) { show(one(id)); dock.frame(); }
      expect(dock.resolveAt(1, a)).toEqual({ id: 'A' });
      expect(dock.resolveAt(1, b)).toEqual({ stale: true });
    });

    it('снимки, отданные только старым slot/N.svg, версию плагина не вытесняют', () => {
      const { dock, show } = setup(one('first'));
      const { version } = dock.frame();
      for (const id of ['x1', 'x2', 'x3', 'x4']) { show(one(id)); dock.svg(1); }
      expect(dock.resolveAt(1, version)).toEqual({ id: 'first' });
    });

    it('нажатие по версии снимок не перестраивает', () => {
      const winMan = fakeWinMan([session()]);
      const dock = createDock({ winMan, config: CONFIG, log: () => {} });
      expect(dock.resolveAt(1, 'неизвестная')).toEqual({ stale: true });
      expect(winMan.calls.count).toBe(0);
    });
  });

  it('долгая сборка снимка попадает в лог, обычная — нет', () => {
    // Баг «GET слота 21 с» был виден только по рвущемуся MQTT. Норма на nb —
    // до 240 мс, и порог обязан стоять выше неё.
    const build = (ms, res = { ok: true, sessions: [session()] }) => {
      let t = 0;
      const lines = [];
      createDock({
        winMan: { claudeWtSessions: () => { t += ms; return res; } },
        config: CONFIG,
        log: (m) => lines.push(m),
        clock: () => t,
      }).slots();
      return lines.filter((m) => m.includes('мс'));
    };
    expect(build(240)).toEqual([]);
    expect(build(21000)[0]).toContain('21000 мс');
    // Долгий отказ блокирует службу так же, как долгая удача.
    expect(build(21000, { ok: false, reason: 'нет файла' })).toHaveLength(1);
  });

  it('неудачное чтение не повторяется на каждый опрос, а ждёт срок снимка', () => {
    let now = 1000;
    let calls = 0;
    const winMan = { claudeWtSessions: () => { calls += 1; return { ok: false, reason: 'нет файла' }; } };
    const dock = createDock({ winMan, config: CONFIG, log: () => {}, now: () => now });
    dock.frame();
    dock.frame();
    expect(calls).toBe(1);
    now += 10000;
    dock.frame();
    expect(calls).toBe(2);
  });
});

describe('ряд группы при меню «ещё» (setMenuSession)', () => {
  // head ── co-gone (слота на этой машине нет) ── ex
  const group = () => [
    session({ id: 'head', title: 'head', lastActivity: 100 }),
    session({ id: 'ex', title: 'ex', lastActivity: 50, headId: 'co-gone' }),
    session({ id: 'top', title: 'top', lastActivity: 80 }),
  ];
  const idsOf = (dock, version) => [1, 2, 3].map((n) => dock.resolveAt(n, version)?.id ?? null);

  it('потомки через промежуточного coord без слота — по полному дереву heads', () => {
    const winMan = {
      claudeWtSessions: () => ({ ok: true, sessions: group(), heads: { ex: 'co-gone', 'co-gone': 'head' } }),
    };
    const dock = createDock({ winMan, config: CONFIG, log: () => {}, childIds: () => new Set(['ex']) });
    expect(idsOf(dock, dock.frame().version)).toEqual(['head', 'top', null]);
    dock.setMenuSession('head', 1);
    expect(idsOf(dock, dock.frame().version)).toEqual(['ex', null, null]);
  });

  it('hideChildren и hideDimmed к ряду группы не применяются', () => {
    const sessions = [
      session({ id: 'head', title: 'head' }),
      session({ id: 'kid', title: 'kid', headId: 'head' }),
      session({ id: 'dim', title: 'dim', headId: 'head' }),
    ];
    const dock = createDock({
      winMan: fakeWinMan(sessions), config: CONFIG, log: () => {},
      childIds: () => new Set(['kid', 'dim']), dimmedIds: () => new Set(['dim']),
    });
    expect(idsOf(dock, dock.frame().version)).toEqual(['head', null, null]);
    dock.setMenuSession('head', 1);
    expect(idsOf(dock, dock.frame().version).sort()).toEqual(['dim', 'kid', null].sort());
  });

  it('нажатие без версии (старый плагин, MQTT) — по ряду группы и с признаком nav', () => {
    const sessions = [session({ id: 'head', title: 'head' }), session({ id: 'kid', title: 'kid', headId: 'head' })];
    const dock = createDock({ winMan: fakeWinMan(sessions), config: CONFIG, log: () => {} });
    expect(dock.resolve(1)).toEqual({ id: 'head' });
    dock.setMenuSession('head', 1);
    expect(dock.resolve(1)).toEqual({ id: 'kid', nav: true });
    expect(dock.svg(1)).toContain('kid');
    dock.setMenuSession(null);
    expect(dock.resolve(1)).toEqual({ id: 'head' });
  });

  it('смена меню до первого чтения ничего не ломает: ряд строится при первом опросе', () => {
    const sessions = [session({ id: 'head', title: 'head' }), session({ id: 'kid', title: 'kid', headId: 'head' })];
    const winMan = fakeWinMan(sessions);
    const dock = createDock({ winMan, config: CONFIG, log: () => {} });
    dock.setMenuSession('head', 1);
    expect(winMan.calls.count).toBe(0);
    expect(dock.resolveAt(1, dock.frame().version)).toEqual({ id: 'kid', nav: true });
  });

  it('ряд группы перечитывается своим интервалом, как обычный, и его версия остаётся годной', () => {
    let now = 1000;
    const sessions = [session({ id: 'head', title: 'head' }), session({ id: 'kid', title: 'kid', headId: 'head' })];
    const winMan = fakeWinMan(sessions);
    const dock = createDock({ winMan, config: CONFIG, log: () => {}, now: () => now });
    dock.frame();
    dock.setMenuSession('head', 1);
    const nav = dock.frame();
    now += 20_000;
    expect(dock.frame().version).toBe(nav.version);
    expect(winMan.calls.count).toBe(2);
    expect(dock.resolveAt(1, nav.version)).toEqual({ id: 'kid', nav: true });
  });
  it('onChange — только когда смена меню сменила ряд (для долгого опроса слотов)', () => {
    const sessions = [
      session({ id: 'head', title: 'head' }), session({ id: 'kid', title: 'kid', headId: 'head' }),
      session({ id: 'lone', title: 'lone' }),
    ];
    const onChange = vi.fn();
    const dock = createDock({ winMan: fakeWinMan(sessions), config: CONFIG, log: () => {}, onChange });
    dock.setMenuSession('head', 1);
    expect(onChange).not.toHaveBeenCalled(); // до первого чтения ряд не меняется
    dock.setMenuSession(null);
    dock.frame();
    dock.setMenuSession('head', 1);
    expect(onChange).toHaveBeenCalledOnce();
    dock.setMenuSession('head', 1);
    expect(onChange).toHaveBeenCalledOnce();
    dock.setMenuSession(null);
    expect(onChange).toHaveBeenCalledTimes(2);
    dock.setMenuSession('lone', 2); // группы нет — ряд тот же
    expect(onChange).toHaveBeenCalledTimes(2);
  });
});

describe('дети в тихих режимах звонка (решение Стаса 05.12)', () => {
  // Через настоящий список сессий, как «тихий конец хода»: id сессии в `s.id`.
  const FOCUSED = 1000;
  const listed = (kidAgent, kidSlot = {}) => buildSessionList({
    slots: {
      head: { titles: ['head'], cwd: '/x/head', focusedAt: FOCUSED },
      kid: { titles: ['kid'], cwd: '/x/kid', focusedAt: FOCUSED, ...kidSlot },
    },
    openMap: new Map([['head', 1], ['kid', 2]]),
    mons: [],
    progress: {
      head: normalizeProgress({ state: 'active', updated: FOCUSED + 1 }),
      kid: normalizeProgress({ state: 'review', event: 'stop', updated: FOCUSED + 50, ...kidAgent }),
    },
    heads: { kid: 'head' },
  });
  const KIDS = () => new Set(['kid']);
  const dockOf = (sessions, muted, over = {}) => createDock({
    winMan: fakeWinMan(sessions), config: { streamdock: { ...CONFIG.streamdock, ...over } }, log: () => {},
    childIds: KIDS, childrenMuted: () => muted,
  });
  const navStatus = (sessions, muted) => {
    const dock = dockOf(sessions, muted);
    dock.setMenuSession('head', 1);
    return dock.slots().find((s) => s.id === 'kid')?.status;
  };

  it('ряд группы: готовый ребёнок в тихом режиме не review, в all — review', () => {
    expect(navStatus(listed(), true)).toBe('idle');
    expect(navStatus(listed({ state: 'idle', event: 'attention' }), true)).toBe('idle');
    expect(navStatus(listed(), false)).toBe('review');
    expect(navStatus(listed({ state: 'idle', event: 'attention' }), false)).toBe('review');
  });

  it('ряд группы: вопрос ребёнка и «непросмотрено» горят и в тихом режиме', () => {
    expect(navStatus(listed({ state: 'question', event: 'attention' }), true)).toBe('question');
    const sessions = listed({}, { unreadAt: FOCUSED + 10 });
    expect(sessions.find((s) => s.id === 'kid').agentUnread).toBe(true);
    expect(navStatus(sessions, true)).toBe('review');
  });

  it('hideChildren: false — обычный ряд гасит ребёнка так же', () => {
    const status = (muted) => dockOf(listed(), muted, { hideChildren: false })
      .slots().find((s) => s.id === 'kid')?.status;
    expect(status(true)).toBe('idle');
    expect(status(false)).toBe('review');
  });

  it('head не ребёнок: его конец хода горит и в тихом режиме', () => {
    const sessions = listed().map((s) => (s.id === 'head' ? { ...s, agentState: 'review', agentSeen: false } : s));
    expect(dockOf(sessions, true).slots().find((s) => s.id === 'head')?.status).toBe('review');
  });

  it('строки списка не правятся: HA и openHASP читают свои', () => {
    const sessions = listed();
    dockOf(sessions, true).slots();
    expect(sessions.find((s) => s.id === 'kid').agentSeen).toBe(false);
  });
});

describe('буква модели на кнопке (решение Стаса 05.12)', () => {
  const kid = { headId: 'h', leaf: true, agentModelFamily: 'sonnet' };
  const modelOf = (over) => {
    const dock = createDock({ winMan: fakeWinMan([session({ id: 'x', ...over })]), config: CONFIG, log: () => {} });
    const slot = dock.slots().find((s) => s.id === 'x');
    return { model: slot.model, svg: dock.svg(slot.slot) };
  };

  it('ребёнок head без своих детей с modelFamily — буква в слоте и на картинке', () => {
    const { model, svg } = modelOf(kid);
    expect(model).toBe('S');
    expect(svg).toMatch(/text-anchor="end"[^>]*fill-opacity="0.55">S<\/text>/);
  });

  it('head, самостоятельная сессия, ребёнок без modelFamily, старый дамп без leaf — буквы нет', () => {
    for (const over of [
      { ...kid, headId: null, leaf: false },
      { ...kid, leaf: false },
      { ...kid, headId: null, leaf: true },
      { ...kid, agentModelFamily: '' },
      { headId: 'h', agentModelFamily: 'opus' },
    ]) {
      const { model, svg } = modelOf(over);
      expect(model, JSON.stringify(over)).toBe('');
      expect(svg).not.toContain('text-anchor="end"');
    }
  });
});

describe('остывающий кеш на доске', () => {
  const AT = 1_800_000_000;
  const RED_FROM = AT + 3595 - 900;
  const cached = (over = {}) => session({
    agentState: 'idle', cacheAt: AT, cacheOwn: { agentState: 'idle', agentUpdated: AT }, ...over,
  });

  it('краснеет и гаснет от хода времени, без смены данных; версия кадра меняется', () => {
    let nowSec = RED_FROM - 1;
    const dock = createDock({ winMan: fakeWinMan([cached()]), config: CONFIG, log: () => {}, now: () => nowSec * 1000 });
    const before = dock.frame();
    expect(before.slots[0].svg).not.toContain(BG_CACHE);
    nowSec = RED_FROM + 60;
    const red = dock.frame();
    expect(red.slots[0].svg).toContain(`fill="${BG_CACHE}"`);
    expect(red.version).not.toBe(before.version);
    nowSec = AT + 3600;
    expect(dock.frame().slots[0].svg).not.toContain(BG_CACHE);
  });

  it('ряд группы красится тем же правилом', () => {
    const sessions = [
      cached({ id: 'h', title: 'head' }),
      cached({ id: 'c', title: 'kid', headId: 'h', agentState: 'active' }),
    ];
    const dock = createDock({ winMan: fakeWinMan(sessions), config: CONFIG, log: () => {}, now: () => RED_FROM * 1000 });
    dock.frame();
    // Меню на ребёнке: ряд — head и дети.
    dock.setMenuSession('c', 1);
    const [head, kid] = dock.frame().slots;
    expect(head.svg).toContain(`fill="${BG_CACHE}"`);
    expect(kid.svg).not.toContain(BG_CACHE);
  });

  it('autoExtendIds гасит cacheRed у слота и сразу пересобирает кадр в пределах intervalMs', () => {
    let autoExtend = new Set();
    const sessions = [
      cached({ id: 's1', title: 'ext' }),
      cached({ id: 's2', title: 'cold' }),
    ];
    const winMan = fakeWinMan(sessions);
    const dock = createDock({
      winMan, config: CONFIG, log: () => {}, now: () => RED_FROM * 1000,
      autoExtendIds: () => autoExtend,
    });
    const byId = () => Object.fromEntries(dock.slots().filter((s) => s.id).map((s) => [s.id, s]));
    const firstVersion = dock.frame().version;
    expect(byId().s1.cacheRed).toBe(true);
    expect(byId().s2.cacheRed).toBe(true);

    // Время не сдвигалось (внутри intervalMs), но autoExtend изменился.
    autoExtend = new Set(['s1']);
    const second = dock.frame();
    expect(byId().s1.cacheRed).toBe(false);
    expect(byId().s2.cacheRed).toBe(true);
    expect(second.version).not.toBe(firstVersion);
    expect(second.slots.find((s) => s.svg.includes('>ext</text>')).svg).not.toContain(BG_CACHE);
    expect(second.slots.find((s) => s.svg.includes('>cold</text>')).svg).toContain(BG_CACHE);
    expect(winMan.calls.count).toBe(1);
  });
});

describe('порог красной кнопки из конфига', () => {
  const AT = 1_800_000_000;
  // 20 минут до остывания: при 15 ещё рано, при 25 уже красная.
  const NOW_SEC = AT + 3595 - 1200;
  const cached = session({ agentState: 'idle', cacheAt: AT, cacheOwn: { agentState: 'idle', agentUpdated: AT } });

  it('claudeWt.cacheRedMin берётся на каждой сборке, без перезапуска', () => {
    let cacheRedMin = 25;
    let now = NOW_SEC * 1000;
    const winMan = { ...fakeWinMan([cached]), getClaudeWtConfig: () => ({ cacheRedMin }) };
    const dock = createDock({ winMan, config: CONFIG, log: () => {}, now: () => now });
    const red = () => dock.frame().slots[0].svg.includes(BG_CACHE);
    expect(red()).toBe(true);
    for (const [min, expected] of [[15, false], [0, false], [25, true]]) {
      cacheRedMin = min;
      now += 11000;
      expect(red(), `порог ${min}`).toBe(expected);
    }
  });

  it('конфиг не читается или его нет — 15 минут', () => {
    const broken = { ...fakeWinMan([cached]), getClaudeWtConfig: () => { throw new Error('boom'); } };
    for (const winMan of [broken, fakeWinMan([cached])]) {
      const at = (sec) => createDock({ winMan, config: CONFIG, log: () => {}, now: () => sec * 1000 }).frame().slots[0].svg;
      expect(at(NOW_SEC)).not.toContain(BG_CACHE);
      expect(at(AT + 3595 - 900)).toContain(BG_CACHE);
    }
  });
});

describe('сессия, открытая в Answer', () => {
  it('обведена белой рамкой; рамка меняет версию и гаснет без перечитывания', () => {
    let open = null;
    const winMan = fakeWinMan([session(), session({ id: 'bbb', title: 'beta', lastActivity: 50 })]);
    const dock = createDock({ winMan, config: CONFIG, log: () => {}, answerId: () => open });
    const plain = dock.frame();
    const framed = (frame) => frame.slots.filter(({ svg }) => svg.includes('stroke-width="6"'));
    expect(framed(plain)).toEqual([]);
    open = 'bbb';
    const lit = dock.frame();
    expect(framed(lit).map(({ slot }) => slot)).toEqual([2]);
    expect(lit.version).not.toBe(plain.version);
    open = null;
    expect(dock.frame().version).toBe(plain.version);
    expect(winMan.calls.count).toBe(1);
  });
});

describe('waiting(): snooze и пробуждение', () => {
  it('скрывает отложенные и потомков отложенной head, возвращает проснувшуюся и обновляется через refreshWaiting без сети', () => {
    let snoozed = new Set(['head']);
    let woken = 0;
    const sessions = [
      session({ id: 'head', title: 'head', windowId: 1, agentState: 'question', agentSeen: false, lastActivity: 10 }),
      session({ id: 'kid', title: 'kid', windowId: 2, headId: 'head', agentState: 'question', agentSeen: false, lastActivity: 20 }),
      session({ id: 'codex-s', title: 'codex-s', vendor: 'codex', windowId: 3, agentState: 'review', agentSeen: true, focusedAt: 50, lastActivity: 30 }),
    ];
    const winMan = fakeWinMan(sessions, { heads: { kid: 'head' } });
    const dock = createDock({
      winMan, config: CONFIG, log: () => {},
      snoozedIds: () => snoozed,
      wokenUnreadAt: (id) => (id === 'codex-s' ? woken : 0),
    });
    dock.frame();
    expect(dock.waiting()).toEqual([]);

    // Проснулась codex-s и снят snooze с head: refreshWaiting пересчитывает без повторного чтения сессий.
    snoozed = new Set();
    woken = 100;
    dock.refreshWaiting();
    expect(dock.waiting().map((w) => w.id)).toEqual(['head', 'kid', 'codex-s']);
    expect(winMan.calls.count).toBe(1);
  });

  it('отложенная закрытая head не гасит живых потомков', () => {
    const kid = session({ id: 'kid', title: 'kid', windowId: 2, headId: 'gone', agentState: 'question', agentSeen: false });
    const winMan = fakeWinMan([kid], { heads: { kid: 'gone' }, closed: new Set(['gone']) });
    const dock = createDock({ winMan, config: CONFIG, log: () => {}, snoozedIds: () => new Set(['gone']) });
    dock.frame();
    expect(dock.waiting().map((w) => w.id)).toEqual(['kid']);
    dock.refreshWaiting();
    expect(dock.waiting().map((w) => w.id)).toEqual(['kid']);
  });
});
