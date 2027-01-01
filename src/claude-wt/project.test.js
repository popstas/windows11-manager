import { describe, it, expect, vi } from 'vitest';
import { focusSpawnedWindow, focusNewTerminalWindow, openClaudeProject, resumeClaudeSession, openAgentInDir, openShellInDir } from './project.js';
import { cursorRule } from './cursor-place.js';

/**
 * Часы и ожидание — подставные: настоящие четыре секунды паузы проверяли бы
 * только терпение, а порядок «дождались окна → выждали расстановку → подняли»
 * виден лишь по журналу вызовов.
 */
function harness({ appearsAfterMs = 0, found = { id: 77 } } = {}) {
  const calls = [];
  let clock = 1000;
  return {
    calls,
    deps: {
      now: () => clock,
      wait: (ms) => { calls.push(`wait:${ms}`); clock += ms; return Promise.resolve(); },
      findWindow: (title) => {
        calls.push(`find:${title}`);
        return clock - 1000 >= appearsAfterMs ? found : null;
      },
      place: (w, title) => { calls.push(`place:${w.id}:${title}`); return Promise.resolve(true); },
      focus: (id) => { calls.push(`focus:${id}`); return Promise.resolve(true); },
      waitMs: 15000,
      pollMs: 250,
      settleMs: 4000,
    },
  };
}

describe('focusSpawnedWindow', () => {
  it('поднимает окно, появившееся сразу, — но не раньше паузы на расстановку', async () => {
    const h = harness();
    expect(await focusSpawnedWindow('skill-do', h.deps)).toBe(true);
    // Место — раньше фокуса: окно, получившее ввод до переезда в свою
    // геометрию, читается как «открылось только сейчас», когда через секунду
    // прыгает на место.
    expect(h.calls).toEqual(['find:skill-do', 'wait:4000', 'place:77:skill-do', 'focus:77']);
  });

  it('ждёт окно опросом, пока заголовок ставит запускающийся claude', async () => {
    const h = harness({ appearsAfterMs: 500 });
    expect(await focusSpawnedWindow('skill-do', h.deps)).toBe(true);
    expect(h.calls).toEqual([
      'find:skill-do', 'wait:250',
      'find:skill-do', 'wait:250',
      'find:skill-do', 'wait:4000',
      'place:77:skill-do', 'focus:77',
    ]);
  });

  it('не поднимает ничего, если окно так и не появилось', async () => {
    const h = harness({ appearsAfterMs: Infinity });
    expect(await focusSpawnedWindow('skill-do', h.deps)).toBe(false);
    // Паузы на расстановку среди вызовов нет: поднимать нечего, и ждать нечего.
    expect(h.calls.filter(c => c === 'wait:4000')).toEqual([]);
    expect(h.calls.some(c => c.startsWith('focus:'))).toBe(false);
  });

  // Ребёнок head отвечает объектом с `focus: false` всегда (решение Стаса
  // 04.12): даже позванный без `raise: false`, хвост фокус не отдаёт.
  it('place с focus: false — без фокуса, но окно считается поднятым', async () => {
    const h = harness();
    h.deps.place = (w) => { h.calls.push(`place:${w.id}`); return Promise.resolve({ desktop: 1, focus: false }); };
    expect(await focusSpawnedWindow('skill-do', h.deps)).toBe(true);
    expect(h.calls.some(c => c.startsWith('focus:'))).toBe(false);
  });

  // Входящие из Telegram: окно приходит само, без просьбы человека, и
  // поднимать его поверх того, чем он занят, нельзя.
  it('raise: false — ставит на место, но не поднимает', async () => {
    const h = harness();
    expect(await focusSpawnedWindow('skill-do', { ...h.deps, raise: false })).toBe(true);
    expect(h.calls).toEqual(['find:skill-do', 'wait:4000', 'place:77:skill-do']);
  });

  it('ребёнок head (raise: false, ответ-объект) — фокуса нет и стол не трогается', async () => {
    const h = harness();
    h.deps.place = (w) => { h.calls.push(`place:${w.id}`); return Promise.resolve({ desktop: 2, focus: false }); };
    expect(await focusSpawnedWindow('skill-do', { ...h.deps, raise: false })).toBe(true);
    expect(h.calls).toEqual(['find:skill-do', 'wait:4000', 'place:77']);
  });

  // Входящие из Telegram (решение Стаса 04.12): флаг доезжает до постановки,
  // иначе placeSpawnedWindow поднял бы окно bringToTop() и отдал ему фокус.
  it('raise: false доезжает до place, raise по умолчанию — тоже', async () => {
    const h = harness();
    const seen = [];
    h.deps.place = (w, title, mark, cursor, opts) => { seen.push(opts); return Promise.resolve(null); };
    await focusSpawnedWindow('skill-do', { ...h.deps, raise: false });
    await focusSpawnedWindow('skill-do', h.deps);
    expect(seen).toEqual([{ raise: false, defaultZone: true }, { raise: true, defaultZone: true }]);
  });

  it('place с focus: true — фокус со столом из ответа', async () => {
    const h = harness();
    const seen = [];
    h.deps.place = () => Promise.resolve({ desktop: 2, focus: true });
    h.deps.focus = (id, mark, desktop) => { seen.push([id, desktop]); return Promise.resolve(true); };
    await focusSpawnedWindow('skill-do', h.deps);
    expect(seen).toEqual([[77, 2]]);
  });

  it('перестаёт ждать по таймауту, а не опрашивает вечно', async () => {
    const h = harness({ appearsAfterMs: Infinity });
    await focusSpawnedWindow('skill-do', h.deps);
    // 15 с ожидания тактом в 250 мс — шестьдесят опросов и ни одним больше.
    expect(h.calls.filter(c => c === 'wait:250').length).toBe(60);
  });
});

/**
 * Запуск и окна — подставные: настоящий терминал проверял бы наличие Windows, а
 * не то, что здесь важно, — какая команда собралась и какое окно поднялось.
 */
function resumeHarness({ cfg = {}, deps = {} } = {}) {
  const spawned = [];
  const focused = [];
  const seen = [];
  return {
    spawned,
    focused,
    seen,
    deps: {
      cfg: {
        launch: { args: ['ssh', '-t', 'pc-virt', 'ccfzf --session {id} --kiosk'] },
        projects: [{ name: 'em', cwd: '/home/popstas/projects/ExpertizeMe', profile: 'Work' }],
        ...cfg,
      },
      spawnProcess: (command, args) => {
        spawned.push({ command, args });
        return { unref: () => {} };
      },
      listWindows: () => [{ id: 11 }, { id: 22 }],
      waitForWindow: async (knownIds) => {
        seen.push([...knownIds]);
        return { id: 33 };
      },
      focus: async (windowId) => { focused.push(windowId); return true; },
      wait: async () => {},
      ...deps,
    },
  };
}

// Заголовков-тёзок много (`home`): окно, уже открытое к моменту запуска, — не
// новое, и ставить его в зону или фокусировать нельзя.
describe('focusSpawnedWindow и открытая тёзка', () => {
  const titled = (id, title) => ({ id, getTitle: () => title });

  it('тёзка, открытая раньше, пропускается; берётся появившееся окно', async () => {
    const windows = [titled(11, 'home')];
    const placed = [];
    const focused = [];
    expect(await focusSpawnedWindow('home', {
      listWindows: () => windows,
      wait: async (ms) => { if (ms === 250) windows.unshift(titled(12, 'other'), titled(33, 'home')); },
      place: async (w) => { placed.push(w.id); return null; },
      focus: async (id) => { focused.push(id); return true; },
      waitMs: 15000, pollMs: 250, settleMs: 0,
    })).toBe(true);
    expect(placed).toEqual([33]);
    expect(focused).toEqual([33]);
  });
});

describe('resumeClaudeSession', () => {
  // features.localSource: у местной сессии каталог — путь Windows, а шаблон
  // запуска ведёт по ssh на pc-virt, где её нет.
  it('местную сессию не запускает по ssh — отказ с причиной', async () => {
    const h = resumeHarness();
    const res = await resumeClaudeSession({ id: '12719dec', cwd: 'C:\\projects\\python\\talks-reducer' }, h.deps);
    expect(res).toMatchObject({ ok: false, action: 'local' });
    expect(res.reason).toMatch(/local session/);
    expect(h.spawned).toEqual([]);
  });

  it('собирает команду возобновления из launch и профиля каталога', async () => {
    const h = resumeHarness();
    const res = await resumeClaudeSession(
      { id: '60a28071', cwd: '/home/popstas/projects/ExpertizeMe' },
      h.deps,
    );
    expect(res).toEqual({ ok: true, action: 'resume', sessionId: '60a28071' });
    expect(h.spawned).toEqual([{
      command: 'wt.exe',
      // Профиль подставлен по каталогу: собранная в пикере команда его теряет,
      // и ради этого просьба вообще ходит через менеджер.
      args: ['-w', '-1', '-p', 'Work', 'ssh', '-t', 'pc-virt', 'ccfzf --session 60a28071 --kiosk'],
    }]);
  });

  it('поднимает окно, которого не было среди терминалов до запуска', async () => {
    const h = resumeHarness();
    await resumeClaudeSession({ id: 'abc' }, h.deps);
    await vi.waitFor(() => expect(h.focused).toEqual([33]));
    // Список снят до spawn — иначе новое окно уже не отличить от старых.
    expect(h.seen).toEqual([[11, 22]]);
  });

  describe('владелец сессии из дампа (projectCwd)', () => {
    const cfg = { projects: [{ name: 'repo', cwd: '/p/repo', profile: 'Work' }] };
    const profileOf = args => (args.includes('-p') ? args[args.indexOf('-p') + 1] : '');

    it('профиль — по владельцу сессии (worktree), а не по её каталогу', async () => {
      const h = resumeHarness({ cfg, deps: { projectCwdOf: id => (id === 'w1' ? '/p/repo' : '') } });
      await resumeClaudeSession({ id: 'w1', cwd: '/p/repo.feat' }, h.deps);
      expect(profileOf(h.spawned[0].args)).toBe('Work');
    });

    it('владелец не известен (имя вместо id, дамп без поля) — профиль по каталогу, как раньше', async () => {
      const asked = [];
      const h = resumeHarness({ cfg, deps: { projectCwdOf: (id) => { asked.push(id); return ''; } } });
      await resumeClaudeSession({ id: 'planfix-42', cwd: '/p/repo' }, h.deps);
      expect(asked).toEqual(['planfix-42']);
      expect(profileOf(h.spawned[0].args)).toBe('Work');
      const g = resumeHarness({ cfg, deps: { projectCwdOf: () => '' } });
      await resumeClaudeSession({ id: 'w1', cwd: '/p/repo.feat' }, g.deps);
      expect(profileOf(g.spawned[0].args)).toBe('');
    });

    it('местность судится по каталогу сессии, а не по владельцу', async () => {
      const h = resumeHarness({ cfg, deps: { projectCwdOf: () => '/p/repo' } });
      const res = await resumeClaudeSession({ id: 'x', cwd: 'C:\\work\\local-repo' }, h.deps);
      expect(res).toMatchObject({ ok: false, action: 'local' });
      expect(h.spawned).toEqual([]);
    });
  });

  it('каталог без своего профиля не добавляет профильных аргументов', async () => {
    const h = resumeHarness();
    await resumeClaudeSession({ id: 'abc', cwd: '/home/popstas/projects/other' }, h.deps);
    expect(h.spawned[0].args).toEqual(['-w', '-1', 'ssh', '-t', 'pc-virt', 'ccfzf --session abc --kiosk']);
  });

  it('без id не запускает ничего: резюмировать нечего', async () => {
    const h = resumeHarness();
    expect(await resumeClaudeSession({ cwd: '/p/x' }, h.deps)).toEqual({
      ok: false, reason: 'id is required',
    });
    expect(h.spawned).toEqual([]);
  });

  it('упавший запуск возвращает отказ, а не тишину', async () => {
    const h = resumeHarness({
      deps: { spawnProcess: () => { throw new Error('wt.exe not found'); } },
    });
    expect(await resumeClaudeSession({ id: 'abc' }, h.deps)).toEqual({
      ok: false, action: 'spawn', reason: 'wt.exe not found',
    });
    expect(h.focused).toEqual([]);
  });

  it('старый конфиг с launch.command запускает им, а не реестром', async () => {
    const h = resumeHarness({
      cfg: { launch: { command: 'wt.exe', args: ['-w', '-1', 'ssh', '{id}'] } },
    });
    await resumeClaudeSession({ id: 'abc' }, h.deps);
    expect(h.spawned).toEqual([{ command: 'wt.exe', args: ['-w', '-1', 'ssh', 'abc'] }]);
  });
});

describe('resumeClaudeSession: скрытое возобновление с сообщением', () => {
  const reconnect = { terminal: 'wez', terminals: { wez: { command: 'wezterm-gui.exe', args: ['start', '--'], reconnect: true } } };
  function run({ cfg = {}, opts = {}, ...over } = {}) {
    const order = [];
    const handle = { attach: vi.fn(), drop: vi.fn() };
    const markBackground = vi.fn((id, name) => { order.push(['mark', id, name]); return handle; });
    const h = resumeHarness({
      cfg,
      deps: {
        projectCwdOf: () => '',
        minimizeNew: vi.fn(async () => 33),
        activeId: () => 11,
        focusNew: vi.fn(async () => true),
        spawnProcess: (command, args) => { order.push(['spawn', command, args]); return { unref: () => {} }; },
        ...over,
      },
    });
    return resumeClaudeSession({
      id: 'abc', cwd: '/p/x', name: 'x-2', promptB64: 'QUJD', background: true, markBackground, ...opts,
    }, h.deps).then(res => ({ res, order, handle, deps: h.deps }));
  }

  it('отметка до запуска; окно сворачивается, а не фокусируется', async () => {
    const h = await run();
    expect(h.res).toEqual({ ok: true, action: 'resume', sessionId: 'abc' });
    expect(h.order.map(o => o[0])).toEqual(['mark', 'spawn']);
    expect(h.order[0]).toEqual(['mark', 'abc', 'x-2']);
    expect(h.order[1][2].at(-1)).toBe('ccfzf --session abc --kiosk -- -- "$(printf %s QUJD | base64 --decode)"');
    expect(h.deps.minimizeNew).toHaveBeenCalledWith(new Set([11, 22]), { prevActive: 11 });
    expect(h.deps.focusNew).not.toHaveBeenCalled();
    await new Promise(r => setImmediate(r));
    expect(h.handle.attach).toHaveBeenCalledWith(33);
  });

  it('повтор после обрыва ssh идёт без текста', async () => {
    const h = await run({ cfg: reconnect });
    const args = h.order[1][2];
    const retry = Buffer.from(args[args.indexOf('--retry') + 1], 'base64').toString('utf8');
    expect(retry).toContain('ccfzf --session abc --kiosk');
    expect(retry).not.toContain('QUJD');
    expect(args.at(-1)).toContain('QUJD');
  });

  it('spawn бросил — отметка снята', async () => {
    const h = await run({ spawnProcess: () => { throw new Error('ENOENT'); } });
    expect(h.res).toEqual({ ok: false, action: 'spawn', reason: 'ENOENT' });
    expect(h.handle.drop).toHaveBeenCalled();
  });

  it('шаблону нечем нести сообщение или некому отметить — отказ без запуска', async () => {
    const noTail = await run({ cfg: { launch: { args: ['wt.exe', 'ssh', '{id}'] } } });
    expect(noTail.res).toMatchObject({ ok: false, reason: expect.stringContaining('ccfzf --session {id}') });
    expect(noTail.order).toEqual([]);
    const noMarks = await run({ opts: { markBackground: undefined } });
    expect(noMarks.res.ok).toBe(false);
    expect(noMarks.order).toEqual([]);
  });
});

/**
 * Экран для нового окна называет пикер — точкой курсора в теле просьбы.
 * Проверяется правило, а не постановка: `setBounds` на машине без Windows не
 * зовётся, а ошибка «окно уехало не на тот экран» видна только глазами.
 */
describe('cursorRule', () => {
  const mon = (area, scaleFactor = 1) => ({
    bounds: area,
    getWorkArea: () => area,
    getScaleFactor: () => scaleFactor,
  });
  const MON = mon({ x: 1920, y: 0, width: 2560, height: 1440 });
  const win = (bounds) => ({ id: 77, getBounds: () => bounds });

  it('без памяти о месте берёт размер у самого окна', () => {
    expect(cursorRule({
      win: win({ x: 0, y: 0, width: 1000, height: 800 }),
      cursor: { x: 2000, y: 100 },
      slot: null,
      monitorAt: () => MON,
    }).rule).toEqual({ window: 77, x: 1920 + 780, y: 320, width: 1000, height: 800 });
  });

  it('слот отдаёт размер, но не место: экран называет курсор', () => {
    // Слот — где окно стояло когда-то, курсор — куда человек попросил сейчас.
    // Победи слот, галка работала бы только у сессий, которых эта машина ещё не
    // видела: через раз и необъяснимо.
    const rule = cursorRule({
      win: win({ x: 0, y: 0, width: 300, height: 200 }),
      cursor: { x: 2000, y: 100 },
      slot: { bounds: { x: -1920, y: 0, width: 1200, height: 900 } },
      monitorAt: () => MON,
    });
    expect(rule.rule).toEqual({ window: 77, x: 1920 + 680, y: 270, width: 1200, height: 900 });
  });

  it('рабочая область переводится в пространство окна, а не берётся как есть', () => {
    // Два пространства координат: Monitor.getWorkArea() отдаёт числа как есть,
    // а Window.setBounds() умножает их на масштаб монитора. Без перевода окно
    // на мониторе с масштабом уезжает к соседу — та же поломка, что уже была у
    // плитки (AGENTS.md, «FancyZones coordinate system & DPI gotchas»).
    const rule = cursorRule({
      win: win({ x: 0, y: 0, width: 1000, height: 800 }),
      cursor: { x: 100, y: 100 },
      slot: null,
      monitorAt: () => mon({ x: 0, y: 0, width: 2893, height: 1728 }, 1.25),
    });
    // 2893/1.25 = 2314, 1728/1.25 = 1382 — и центр считается уже в них.
    expect(rule.rule).toEqual({ window: 77, x: 657, y: 291, width: 1000, height: 800 });
  });

  it('центр считается по рабочей области, а не по полным границам', () => {
    // Панель задач съедает низ экрана, и по полным границам окно уехало бы
    // вниз на половину её высоты.
    const rule = cursorRule({
      win: win({ x: 0, y: 0, width: 1000, height: 800 }),
      cursor: { x: 100, y: 100 },
      slot: null,
      monitorAt: () => ({
        bounds: { x: 0, y: 0, width: 1920, height: 1080 },
        getWorkArea: () => ({ x: 0, y: 0, width: 1920, height: 1000 }),
        getScaleFactor: () => 1,
      }),
    });
    expect(rule.rule.y).toBe(100);
  });

  it('главный экран отличается от прочих — на нём пометки не будет', () => {
    // Пометка выключает окну автоматику, и на главном экране это выглядело бы
    // поломкой конфига: правила из `config.windows` там делают ровно то, чего
    // от них ждут. Отсутствие `isPrimary` читается как «главный» — сторона
    // осторожная.
    const at = (isPrimary) => cursorRule({
      win: win({ x: 0, y: 0, width: 1000, height: 800 }),
      cursor: { x: 2000, y: 100 },
      slot: null,
      monitorAt: () => ({ ...MON, isPrimary: () => isPrimary }),
    }).primary;
    expect(at(true)).toBe(true);
    expect(at(false)).toBe(false);
    expect(cursorRule({
      win: win({ x: 0, y: 0, width: 1000, height: 800 }),
      cursor: { x: 2000, y: 100 },
      slot: null,
      monitorAt: () => MON,
    }).primary).toBe(true);
  });

  it('просьба «не расставлять» перекладывается из точки в правило', () => {
    // Признак приезжает внутри точки (`parseCursorPoint`), а решает по нему
    // `placeByCursor`. Потеряйся он здесь — окно встало бы под курсором и
    // через секунду уехало в слот, где эта сессия жила вчера.
    const pinned = (cursor) => cursorRule({
      win: win({ x: 0, y: 0, width: 1000, height: 800 }),
      cursor,
      slot: null,
      monitorAt: () => MON,
    }).pinned;
    expect(pinned({ x: 100, y: 100, noAutoplace: true })).toBe(true);
    expect(pinned({ x: 100, y: 100, noAutoplace: false })).toBe(false);
    // Пикер прежней версии поля не шлёт вовсе: это «расставляй как обычно».
    expect(pinned({ x: 100, y: 100 })).toBe(false);
  });

  it('точка вне известных мониторов не ставит окно наугад', () => {
    // Значит конфиг мониторов разошёлся с тем, что видит пикер. Главный экран
    // тут был бы худшим ответом: окно уехало бы с того, где смотрит человек.
    expect(cursorRule({
      win: win({ x: 0, y: 0, width: 1000, height: 800 }),
      cursor: { x: 99999, y: 99999 },
      slot: null,
      monitorAt: () => undefined,
    })).toBe(null);
  });

  it('окно без размеров не ставится: делить нечего', () => {
    expect(cursorRule({
      win: win({ x: 0, y: 0, width: 0, height: 0 }),
      cursor: { x: 2000, y: 100 },
      slot: null,
      monitorAt: () => MON,
    })).toBe(null);
  });
});

describe('focusNewTerminalWindow и курсор', () => {
  function deps(extra = {}) {
    return {
      waitForWindow: async () => ({ id: 33 }),
      focus: async () => true,
      wait: async () => {},
      ...extra,
    };
  }

  it('ставит окно на экран под курсором до фокуса', async () => {
    const calls = [];
    await focusNewTerminalWindow([], deps({
      placeAt: async (win, cursor) => { calls.push(`place:${win.id}:${cursor.x}`); return true; },
      focus: async (id) => { calls.push(`focus:${id}`); return true; },
      cursor: { x: 2000, y: 100 },
    }));
    // Порядок тот же и по той же причине, что у `focusSpawnedWindow`: окно,
    // получившее ввод раньше переезда, читается как «открылось только сейчас».
    expect(calls).toEqual(['place:33:2000', 'focus:33']);
  });

  it('без курсора не ставит ничего — прежнее поведение', async () => {
    const calls = [];
    await focusNewTerminalWindow([], deps({
      placeAt: async () => { calls.push('place'); return true; },
      focus: async (id) => { calls.push(`focus:${id}`); return true; },
    }));
    expect(calls).toEqual(['focus:33']);
  });

  it('defaultZone: зона раньше курсора и до фокуса', async () => {
    const calls = [];
    await focusNewTerminalWindow([], deps({
      defaultZone: true,
      cursor: { x: 2000, y: 100 },
      placeDefault: async (win, cursor) => { calls.push(`zone:${win.id}:${cursor.x}`); return true; },
      placeAt: async () => { calls.push('place'); return true; },
      focus: async (id) => { calls.push(`focus:${id}`); return true; },
    }));
    expect(calls).toEqual(['zone:33:2000', 'focus:33']);
  });

  it('зона не применилась — постановка по курсору как раньше; без defaultZone зону не спрашивают', async () => {
    const calls = [];
    const extra = {
      cursor: { x: 1, y: 2 },
      placeDefault: async () => { calls.push('zone'); return false; },
      placeAt: async () => { calls.push('place'); return true; },
    };
    await focusNewTerminalWindow([], deps({ ...extra, defaultZone: true }));
    await focusNewTerminalWindow([], deps(extra));
    expect(calls).toEqual(['zone', 'place', 'place']);
  });
});

describe('зона по умолчанию: кто её просит', () => {
  const cursor = { x: 5, y: 6 };
  const spies = () => ({ placeDefault: vi.fn(async () => true), placeAt: vi.fn(async () => true) });

  it('openClaudeProject с курсором', async () => {
    const seen = [];
    await openClaudeProject({ cwd: '/p/site', name: 'site-2', reuseOpen: false, cursor }, {
      cfg: { launchNew: { args: ['ssh', 'h', 'claude -n {name}'] }, projects: [] },
      spawnProcess: () => ({ unref: () => {} }),
      listWindows: () => [],
      focusNew: async (known, opts) => { seen.push(opts.defaultZone); return true; },
    });
    expect(seen).toEqual([true]);
  });

  it.each([
    ['openAgentInDir', deps => openAgentInDir('codex', { cwd: '/p/x', cursor }, deps)],
    ['openShellInDir', deps => openShellInDir({ cwd: '/p/x', cursor }, deps)],
  ])('%s', async (_, open) => {
    const s = spies();
    const h = resumeHarness({ deps: s });
    await open(h.deps);
    await vi.waitFor(() => expect(h.focused).toEqual([33]));
    expect(s.placeDefault).toHaveBeenCalledWith({ id: 33 }, cursor);
    expect(s.placeAt).not.toHaveBeenCalled();
  });

  it('resumeClaudeSession не просит: возврат сессии ставится по курсору, как раньше', async () => {
    const s = spies();
    const h = resumeHarness({ deps: s });
    await resumeClaudeSession({ id: 'abc', cursor }, h.deps);
    await vi.waitFor(() => expect(h.focused).toEqual([33]));
    expect(s.placeDefault).not.toHaveBeenCalled();
    expect(s.placeAt).toHaveBeenCalledWith({ id: 33 }, cursor);
  });
});

/**
 * Как `openClaudeProject` опознаёт своё окно.
 *
 * Поймано на живой машине 2026-08-20: просьба с курсором не срабатывала вовсе,
 * потому что окно ждали по заголовку, а его ставит `claude -n` уже на той
 * стороне ssh — `window:not-found +15418ms` при новом hwnd через три секунды.
 * Выглядело это невключённой галкой, и поведением такое не поймать: обе дороги
 * по отдельности работают, просто одна не успевает.
 */
describe('openClaudeProject: чем опознаётся своё окно', () => {
  function deps(extra = {}) {
    const calls = [];
    return {
      calls,
      deps: {
        cfg: { launchNew: { args: ['ssh', '-t', 'pc-virt', 'claude -n {name}'] }, projects: [] },
        spawnProcess: () => ({ unref: () => {} }),
        listWindows: () => [{ id: 11 }, { id: 22 }],
        focusNew: async (known) => { calls.push(`byHwnd:${[...known].join(',')}`); return true; },
        focusByTitle: async (title) => { calls.push(`byTitle:${title}`); return true; },
        ...extra,
      },
    };
  }

  it('с курсором — по hwnd, которого не было до запуска', async () => {
    const h = deps();
    const res = await openClaudeProject(
      { cwd: '/p/site', name: 'site-2', reuseOpen: false, cursor: { x: 4362, y: 693 } },
      h.deps,
    );
    expect(res.ok).toBe(true);
    expect(h.calls).toEqual(['byHwnd:11,22']);
  });

  it('без курсора — по заголовку, как и было', async () => {
    // Обычная дорога ищет окно по заголовку не зря: за ним стоит слот, и слот
    // заведён на ту же сессию, которую заголовок называет.
    const h = deps();
    await openClaudeProject({ cwd: '/p/site', name: 'site-2', reuseOpen: false }, h.deps);
    expect(h.calls).toEqual(['byTitle:site-2']);
  });

  it('список окон снимается до запуска, иначе новое не отличить', async () => {
    const seen = [];
    const h = deps({
      listWindows: () => { seen.push('list'); return [{ id: 11 }]; },
      spawnProcess: () => { seen.push('spawn'); return { unref: () => {} }; },
    });
    await openClaudeProject(
      { cwd: '/p/site', name: 'site-2', reuseOpen: false, cursor: { x: 1, y: 2 } },
      h.deps,
    );
    expect(seen).toEqual(['list', 'spawn']);
  });
});

describe('openClaudeProject: первый промпт', () => {
  const REMOTE = `exec $SHELL -ic 'cd -- "$1" && exec claude -n "$2"' x '{cwd}' '{name}'`;
  function run(cfg, opts) {
    const spawned = [];
    const deps = {
      cfg: { projects: [], ...cfg },
      spawnProcess: (command, args) => { spawned.push([command, ...args]); return { unref: () => {} }; },
      listWindows: () => [],
      focusNew: async () => true,
      focusByTitle: async () => true,
    };
    return openClaudeProject({ cwd: '/p/site', name: 'site-2', reuseOpen: false, ...opts }, deps)
      .then(res => ({ res, spawned }));
  }

  it('с промптом команда берётся из выведенного шаблона', async () => {
    const { res, spawned } = await run(
      { launchNew: { args: ['ssh', '-t', 'h', REMOTE] } },
      { promptB64: 'QUJD' },
    );
    expect(res.ok).toBe(true);
    expect(spawned[0].at(-1)).toContain(`exec claude -n "$2" -- "$(printf %s QUJD | base64 --decode)"'`);
  });

  it('без промпта — прежний launchNew, хвоста нет', async () => {
    const { spawned } = await run({ launchNew: { args: ['ssh', '-t', 'h', REMOTE] } }, {});
    expect(spawned[0].at(-1)).not.toContain('base64');
  });

  it('с промптом и моделью в команде есть и то, и другое', async () => {
    const { res, spawned } = await run(
      { launchNew: { args: ['ssh', '-t', 'h', REMOTE] } },
      { promptB64: 'QUJD', model: 'opus' },
    );
    expect(res.ok).toBe(true);
    expect(spawned[0].at(-1)).toContain(`exec claude -n "$2" --model opus -- "$(printf %s QUJD | base64 --decode)"'`);
  });

  it('effort доезжает до команды и с промптом, и без него', async () => {
    const launchNew = { args: ['ssh', '-t', 'h', REMOTE] };
    const prompted = await run({ launchNew }, { promptB64: 'QUJD', model: 'sonnet', effort: 'medium' });
    expect(prompted.spawned[0].at(-1))
      .toContain(`exec claude -n "$2" --model sonnet --effort medium -- "$(printf %s QUJD | base64 --decode)"'`);
    const plain = await run({ launchNew }, { effort: 'low' });
    expect(plain.spawned[0].at(-1)).toContain(`exec claude -n "$2" --effort low'`);
  });

  it('отказ называет и модель, и effort', async () => {
    const launchNew = { args: ['ssh', '-t', 'h', 'claude -n {name}'] };
    for (const extra of [{ promptB64: 'QUJD' }, {}]) {
      const { res, spawned } = await run({ launchNew }, { ...extra, model: 'opus', effort: 'low' });
      expect(res.ok).toBe(false);
      expect(res.reason).toMatch(/model opus/);
      expect(res.reason).toMatch(/effort low/);
      expect(spawned).toEqual([]);
    }
  });

  it('свой launchPrompt вместе с моделью - отказ, терминал не запускается', async () => {
    const { res, spawned } = await run(
      { launchNew: { args: ['ssh', '-t', 'h', REMOTE] }, launchPrompt: { args: ['own', '{promptB64}'] } },
      { promptB64: 'QUJD', model: 'opus' },
    );
    expect(res.ok).toBe(false);
    expect(res.reason).toMatch(/launchPrompt/);
    expect(res.reason).toMatch(/model opus/);
    expect(spawned).toEqual([]);
  });

  it('шаблона под промпт нет — отказ, терминал не запускается', async () => {
    const { res, spawned } = await run(
      { launchNew: { args: ['ssh', '-t', 'h', 'claude -n {name}'] } },
      { promptB64: 'QUJD' },
    );
    expect(res.ok).toBe(false);
    expect(res.reason).toMatch(/launchPrompt/);
    expect(spawned).toEqual([]);
  });
});

describe('openClaudeProject: скрытый запуск', () => {
  const REMOTE = `exec $SHELL -ic 'cd -- "$1" && exec claude -n "$2" --session-id "$3"' x '{cwd}' '{name}' '{sessionId}'`;
  function run({ args = ['ssh', '-t', 'h', REMOTE], opts = {}, ...over } = {}) {
    const order = [];
    const handle = { attach: vi.fn(), drop: vi.fn() };
    const markBackground = vi.fn((id, name) => { order.push(['mark', id, name]); return handle; });
    const focusByTitle = vi.fn(async () => true);
    const minimizeNew = vi.fn(async () => 33);
    const deps = {
      cfg: { projects: [], launchNew: { args } },
      spawnProcess: (command, a) => { order.push(['spawn', a.at(-1)]); return { unref: () => {} }; },
      listWindows: () => [{ id: 11 }],
      activeId: () => 11,
      focusByTitle,
      focusNew: vi.fn(async () => true),
      minimizeNew,
      ...over,
    };
    return openClaudeProject({
      cwd: '/p/site', name: 'site-2', reuseOpen: false, promptB64: 'QUJD', background: true, markBackground, ...opts,
    }, deps).then(res => ({ res, order, handle, markBackground, focusByTitle, minimizeNew, deps }));
  }

  it('отметка до запуска с тем же id, что ушёл в команду; хвост сворачивает, а не фокусирует', async () => {
    const h = await run({ opts: { cursor: { x: 1, y: 2 } } });
    expect(h.res.ok).toBe(true);
    expect(h.order.map(o => o[0])).toEqual(['mark', 'spawn']);
    const [, id, name] = h.order[0];
    expect(name).toBe('site-2');
    expect(h.order[1][1]).toContain(`'${id}'`);
    expect(h.minimizeNew).toHaveBeenCalledWith(new Set([11]), expect.objectContaining({ prevActive: 11 }));
    expect(h.focusByTitle).not.toHaveBeenCalled();
    expect(h.deps.focusNew).not.toHaveBeenCalled();
    await new Promise(r => setImmediate(r));
    expect(h.handle.attach).toHaveBeenCalledWith(33);
  });

  it('spawn бросил — отметка снята', async () => {
    const h = await run({ spawnProcess: () => { throw new Error('ENOENT'); } });
    expect(h.res.ok).toBe(false);
    expect(h.handle.drop).toHaveBeenCalled();
  });

  it('шаблон без {sessionId} или некому отметить — отказ, терминал не запускается', async () => {
    const noId = await run({ args: ['ssh', '-t', 'h', `exec $SHELL -ic 'cd -- "$1" && exec claude -n "$2"' x '{cwd}' '{name}'`] });
    expect(noId.res).toMatchObject({ ok: false, reason: expect.stringContaining('{sessionId}') });
    expect(noId.order).toEqual([]);
    const noMarks = await run({ opts: { markBackground: undefined } });
    expect(noMarks.res.ok).toBe(false);
    expect(noMarks.order).toEqual([]);
  });

  it('без background — как раньше: по заголовку, без отметки', async () => {
    const h = await run({ opts: { background: false } });
    expect(h.markBackground).not.toHaveBeenCalled();
    expect(h.minimizeNew).not.toHaveBeenCalled();
    expect(h.focusByTitle).toHaveBeenCalled();
  });
});

describe('openClaudeProject: модель', () => {
  const REMOTE = `exec $SHELL -ic 'cd -- "$1" && exec claude -n "$2"' x '{cwd}' '{name}'`;
  function run(cfg, opts) {
    const spawned = [];
    const deps = {
      cfg: { projects: [], ...cfg },
      spawnProcess: (command, args) => { spawned.push([command, ...args]); return { unref: () => {} }; },
      listWindows: () => [],
      focusNew: async () => true,
      focusByTitle: async () => true,
    };
    return openClaudeProject({ cwd: '/p/site', name: 'site-2', reuseOpen: false, ...opts }, deps)
      .then(res => ({ res, spawned }));
  }

  it('с моделью в команде есть --model', async () => {
    const { res, spawned } = await run({ launchNew: { args: ['ssh', '-t', 'h', REMOTE] } }, { model: 'sonnet' });
    expect(res.ok).toBe(true);
    expect(spawned[0].at(-1)).toContain(`exec claude -n "$2" --model sonnet'`);
  });

  it('без модели - прежний launchNew, --model нет', async () => {
    const { spawned } = await run({ launchNew: { args: ['ssh', '-t', 'h', REMOTE] } }, {});
    expect(spawned[0].at(-1)).not.toContain('--model');
  });

  it('launchNew старой формы - отказ с названным ключом, терминал не запускается', async () => {
    const { res, spawned } = await run(
      { launchNew: { args: ['ssh', '-t', 'h', 'claude -n {name}'] } },
      { model: 'sonnet' },
    );
    expect(res.ok).toBe(false);
    expect(res.reason).toMatch(/claudeWt\.launchNew/);
    expect(res.reason).toMatch(/model/);
    expect(spawned).toEqual([]);
  });
});

describe('openAgentInDir с промптом', () => {
  it('имя экранировано под одинарные кавычки, промпт - base64', async () => {
    const h = resumeHarness();
    const res = await openAgentInDir('codex', { cwd: '/p/x', name: "it's", promptB64: 'aGk=' }, h.deps);
    expect(res).toEqual({ ok: true, action: 'codex-new' });
    expect(h.spawned[0].args.at(-1)).toBe("ccfzf --codex-new '/p/x' --name 'it'\\''s' --prompt-b64 aGk= --kiosk");
  });

  it('свой launchCodex, в котором промпт некуда вставить - отказ с причиной, а не пустой агент', async () => {
    const h = resumeHarness({ cfg: { launchCodex: { args: ['ssh', 'other', "codex-here '{cwd}'"] } } });
    const res = await openAgentInDir('codex', { cwd: '/p/x', name: 'x', promptB64: 'aGk=' }, h.deps);
    expect(res.ok).toBe(false);
    expect(res.reason).toMatch(/launchCodex.*prompt|prompt.*launchCodex/);
    expect(h.spawned).toEqual([]);
  });
});

describe('openShellInDir', () => {
  it('открывает шелл в каталоге шаблоном из launch, каталог экранирован', async () => {
    const h = resumeHarness();
    const res = await openShellInDir({ cwd: "/p/it's here" }, h.deps);
    expect(res).toEqual({ ok: true, action: 'shell' });
    expect(h.spawned[0].args.at(-1)).toBe(`exec $SHELL -ic 'cd -- "$1" && exec $SHELL -i' claude-wt '/p/it'\\''s here'`);
  });

  it('каталог не ssh-стороны — отказ без запуска', async () => {
    const h = resumeHarness();
    const res = await openShellInDir({ cwd: 'C:\\x' }, h.deps);
    expect(res.ok).toBe(false);
    expect(h.spawned).toEqual([]);
  });
});

describe('openAgentInDir codex', () => {
  it.each(['codex', 'agy'])('скрытый %s передаёт spawnId и сохраняет фокус', async agent => {
    const minimizeNew = vi.fn(async () => 33);
    const h = resumeHarness({ deps: { minimizeNew, activeId: () => 11 } });
    const attach = vi.fn();
    const drop = vi.fn();
    const markBackground = vi.fn(() => ({ attach, drop }));
    const opts = { cwd: '/p/x', name: 'task', promptB64: 'YQ==', background: true, markBackground };
    expect((await openAgentInDir(agent, opts, h.deps)).ok).toBe(true);
    expect(markBackground).toHaveBeenCalledWith(expect.any(String), 'task', { pendingAgent: agent });
    expect(h.spawned[0].args.at(-1)).toContain('--spawn-id ' + markBackground.mock.calls[0][0]);
    expect(minimizeNew).toHaveBeenCalledWith(new Set([11, 22]), expect.objectContaining({ prevActive: 11 }));
    expect(attach).toHaveBeenCalledWith(33);
    expect(h.focused).toEqual([]);
    h.deps.spawnProcess = () => { throw Error('spawn'); };
    expect((await openAgentInDir(agent, opts, h.deps)).ok).toBe(false);
    expect(drop).toHaveBeenCalledOnce();
  });

  it('открывает окно launch-шаблоном с ccfzf --codex-new <cwd> --kiosk и профилем каталога', async () => {
    const h = resumeHarness();
    const res = await openAgentInDir('codex', { cwd: '/home/popstas/projects/ExpertizeMe' }, h.deps);
    expect(res).toEqual({ ok: true, action: 'codex-new' });
    expect(h.spawned).toEqual([{
      command: 'wt.exe',
      args: ['-w', '-1', '-p', 'Work', 'ssh', '-t', 'pc-virt', "ccfzf --codex-new '/home/popstas/projects/ExpertizeMe' --kiosk"],
    }]);
  });

  it("каталог экранируется под одинарные кавычки, как {cwd} у launchNew", async () => {
    const h = resumeHarness();
    await openAgentInDir('codex', { cwd: "/p/it's here" }, h.deps);
    expect(h.spawned[0].args.at(-1)).toBe("ccfzf --codex-new '/p/it'\\''s here' --kiosk");
  });

  it('свой launchCodex главнее выведенного из launch', async () => {
    const h = resumeHarness({ cfg: { launchCodex: { args: ['ssh', 'other', "codex-here '{cwd}'"] } } });
    await openAgentInDir('codex', { cwd: '/p/x' }, h.deps);
    expect(h.spawned[0].args.slice(-3)).toEqual(['ssh', 'other', "codex-here '/p/x'"]);
  });

  it('launch без ccfzf --session {id} и без launchCodex — отказ, окно не открывается', async () => {
    const h = resumeHarness({ cfg: { launch: { args: ['ssh', 'pc-virt', 'claude --resume {id}'] } } });
    const res = await openAgentInDir('codex', { cwd: '/p/x' }, h.deps);
    expect(res.ok).toBe(false);
    expect(res.reason).toMatch(/launchCodex/);
    expect(h.spawned).toEqual([]);
  });

  it.each([
    ['', /нужен cwd/],
    ['C:\\projects\\x', /абсолютным/],
    ['relative/dir', /абсолютным/],
    ['/p/a;calc', /управляющие/],
    ['/p/a\nb', /управляющие/],
  ])('кривой каталог %j — отказ без запуска', async (cwd, reason) => {
    const h = resumeHarness();
    const res = await openAgentInDir('codex', { cwd }, h.deps);
    expect(res.ok).toBe(false);
    expect(res.reason).toMatch(reason);
    expect(h.spawned).toEqual([]);
  });

  it('поднимает окно, которого не было среди терминалов до запуска; обёртки переподключения нет', async () => {
    const h = resumeHarness({ cfg: { terminals: { wt: { reconnect: true } } } });
    await openAgentInDir('codex', { cwd: '/p/x' }, h.deps);
    await vi.waitFor(() => expect(h.focused).toEqual([33]));
    expect(h.seen).toEqual([[11, 22]]);
    expect(h.spawned[0].args.join(' ')).not.toMatch(/--retry/);
  });
});

describe('openAgentInDir без openNew', () => {
  it.each(['zzz', 'claude'])('%s — отказ без запуска', async (id) => {
    const h = resumeHarness();
    expect(await openAgentInDir(id, { cwd: '/p/x' }, h.deps)).toEqual({ ok: false, reason: `агент ${id} не открывается в каталоге` });
    expect(h.spawned).toEqual([]);
  });
});

describe('openAgentInDir agy', () => {
  it('открывает окно launch-шаблоном с ccfzf --agy-new <cwd> --kiosk и профилем каталога', async () => {
    const h = resumeHarness();
    const res = await openAgentInDir('agy', { cwd: '/home/popstas/projects/ExpertizeMe' }, h.deps);
    expect(res).toEqual({ ok: true, action: 'agy-new' });
    expect(h.spawned).toEqual([{
      command: 'wt.exe',
      args: ['-w', '-1', '-p', 'Work', 'ssh', '-t', 'pc-virt', "ccfzf --agy-new '/home/popstas/projects/ExpertizeMe' --kiosk"],
    }]);
  });

  it("каталог экранируется под одинарные кавычки", async () => {
    const h = resumeHarness();
    await openAgentInDir('agy', { cwd: "/p/it's here" }, h.deps);
    expect(h.spawned[0].args.at(-1)).toBe("ccfzf --agy-new '/p/it'\\''s here' --kiosk");
  });

  it('свой launchAgy главнее выведенного из launch', async () => {
    const h = resumeHarness({ cfg: { launchAgy: { args: ['ssh', 'other', "agy-here '{cwd}'"] } } });
    await openAgentInDir('agy', { cwd: '/p/x' }, h.deps);
    expect(h.spawned[0].args.slice(-3)).toEqual(['ssh', 'other', "agy-here '/p/x'"]);
  });

  it('launch без ccfzf --session {id} и без launchAgy — отказ, окно не открывается', async () => {
    const h = resumeHarness({ cfg: { launch: { args: ['ssh', 'pc-virt', 'claude --resume {id}'] } } });
    const res = await openAgentInDir('agy', { cwd: '/p/x' }, h.deps);
    expect(res.ok).toBe(false);
    expect(res.reason).toMatch(/launchAgy/);
    expect(h.spawned).toEqual([]);
  });

  it('кривой каталог — отказ без запуска', async () => {
    const h = resumeHarness();
    const res = await openAgentInDir('agy', { cwd: '/p/a;calc' }, h.deps);
    expect(res.ok).toBe(false);
    expect(h.spawned).toEqual([]);
  });
});

describe('скрытый старт WezTerm: openClaudeProject и resumeClaudeSession', () => {
  const REMOTE = `exec $SHELL -ic 'cd -- "$1" && exec claude -n "$2" --session-id "$3"' x '{cwd}' '{name}' '{sessionId}'`;
  const marks = () => ({ attach() {}, drop() {} });

  it.each([
    ['WezTerm', {}, { detached: true, stdio: 'ignore', windowsHide: true }, 77],
    ['backgroundHiddenStart: false', { backgroundHiddenStart: false }, { detached: true, stdio: 'ignore' }, undefined],
    ['Windows Terminal', { terminal: 'wt' }, { detached: true, stdio: 'ignore' }, undefined],
  ])('%s', async (_, over, options, pid) => {
    const cfg = { terminal: 'wez', terminals: { wez: { command: 'wezterm-gui.exe', args: ['start', '--'] } }, projects: [], ...over };
    const spawnProcess = vi.fn(() => ({ pid: 77, unref() {} }));
    const minimizeNew = vi.fn(async () => 33);
    const deps = { spawnProcess, minimizeNew, listWindows: () => [], activeId: () => 11, projectCwdOf: () => '' };
    const opts = { background: true, markBackground: marks };

    await openClaudeProject(
      { cwd: '/p/site', name: 'site-2', reuseOpen: false, ...opts },
      { ...deps, cfg: { ...cfg, launchNew: { args: ['ssh', '-t', 'h', REMOTE] } } },
    );
    await resumeClaudeSession(
      { id: 'abc', ...opts },
      { ...deps, cfg: { ...cfg, launch: { args: ['ssh', '-t', 'h', 'ccfzf --session {id}'] } } },
    );
    expect(spawnProcess.mock.calls.map(c => c[2])).toEqual([options, options]);
    expect(minimizeNew.mock.calls.map(c => c[1].pid)).toEqual([pid, pid]);
  });
});

describe('resumeClaudeSession: bounds закрытого мёртвого окна', () => {
  const bounds = { x: -1200, y: 40, width: 1200, height: 900 };

  it('ставится новому окну после появления, вместо курсора', async () => {
    const order = [];
    const place = vi.fn(async (rule) => { order.push(['place', rule]); });
    const placeAt = vi.fn();
    const h = resumeHarness({ deps: { place, placeAt, focus: async (id) => { order.push(['focus', id]); return true; } } });
    await resumeClaudeSession({ id: 'abc', bounds, cursor: { x: 1, y: 2 } }, h.deps);
    await vi.waitFor(() => expect(order).toHaveLength(2));
    expect(order).toEqual([['place', { window: 33, ...bounds }], ['focus', 33]]);
    expect(placeAt).not.toHaveBeenCalled();
  });

  // Трей поднимает несколько мёртвых сессий разом: «первое новое окно» у всех одно и то же.
  it('WezTerm: место достаётся окну запущенного процесса, а не первому новому', async () => {
    const pids = { 33: 500, 34: 600 };
    const place = vi.fn(async () => {});
    const h = resumeHarness({
      cfg: { terminal: 'wez', terminals: { wez: { command: 'wezterm-gui.exe', args: ['start', '--'] } } },
      deps: {
        place,
        spawnProcess: () => ({ pid: 600, unref: () => {} }),
        getWindow: (id) => ({ processId: pids[id] }),
        waitForWindow: async (known) => {
          const id = [33, 34].find((w) => !known.has(w));
          return id ? { id } : null;
        },
      },
    });
    await resumeClaudeSession({ id: 'abc', bounds }, h.deps);
    await vi.waitFor(() => expect(h.focused).toEqual([34]));
    expect(place).toHaveBeenCalledWith({ window: 34, ...bounds });
  });

  it('WezTerm: по pid окна нет — новое окно получает фокус, но не чужое место', async () => {
    const place = vi.fn(async () => {});
    const h = resumeHarness({
      cfg: { terminal: 'wez', terminals: { wez: { command: 'wezterm-gui.exe', args: ['start', '--'] } } },
      deps: {
        place,
        spawnProcess: () => ({ pid: 600, unref: () => {} }),
        getWindow: () => ({ processId: 1 }),
        waitForWindow: async (known) => (known.has(33) ? null : { id: 33 }),
      },
    });
    await resumeClaudeSession({ id: 'abc', bounds, cursor: { x: 1, y: 2 } }, h.deps);
    await vi.waitFor(() => expect(h.focused).toEqual([33]));
    expect(place).not.toHaveBeenCalled();
  });

  it('скрытому запуску не передаётся', async () => {
    const focusNew = vi.fn(async () => true);
    const minimizeNew = vi.fn(async () => 33);
    const place = vi.fn();
    const h = resumeHarness({ deps: { focusNew, minimizeNew, place, activeId: () => 11, projectCwdOf: () => '' } });
    const res = await resumeClaudeSession({
      id: 'abc', bounds, background: true, markBackground: () => ({ attach: () => {}, drop: () => {} }),
    }, h.deps);
    expect(res.ok).toBe(true);
    expect(minimizeNew).toHaveBeenCalledWith(new Set([11, 22]), { prevActive: 11 });
    expect(focusNew).not.toHaveBeenCalled();
    expect(place).not.toHaveBeenCalled();
  });
});
