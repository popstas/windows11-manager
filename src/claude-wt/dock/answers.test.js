import { describe, it, expect, vi } from 'vitest';
import { createAnswers } from './answers.js';

// Всё внешнее подменено: ни окон, ни wezterm, ни сети. Тексты придуманы.
const WEZ = 'C:\\Program Files\\WezTerm\\wezterm-gui.exe';
const RULE = '─'.repeat(40);
const LINE = 'Придуманный ответ про выбор цвета кнопки?';
const MARK = 'Придуманныйответпровыборцветакнопки';
const screen = (box, line = LINE) => (box === null
  ? `● ${line}\n ❯ 1. Yes\n   2. No\n`
  : [`● ${line}`, '', `${RULE} demo ─`, `❯\u00a0${box}`, RULE, '  status', ''].join('\n'));

const Q = (n, letters) => ({ n, options: [...letters] });
const choices = (id = 'c1', questions = [Q(1, 'ab'), Q(2, 'abc')]) => ({ id, questions, marks: [MARK] });
const session = (sessionId, title, over = {}) => ({ sessionId, title, state: 'review', choices: choices(), ...over });

function setup() {
  const world = {
    time: 10_000,
    active: 10,
    windows: {
      10: { path: WEZ, processId: 42, title: 'demo' },
      20: { path: WEZ, processId: 43, title: 'other' },
      30: { path: 'C:\\Windows\\notepad.exe', processId: 44, title: 'demo' },
    },
    sessions: {
      demo: session('sess-demo', 'demo'),
      other: session('sess-other', 'other', { choices: choices('c-other') }),
    },
    fresh: undefined, // ответ свежего чтения, если он должен отличаться
    box: '',
    raw: undefined, // экран целиком, если он должен отличаться
    panes: undefined,
    send: () => ({ ok: true }),
    on: {}, // list | getText | send: что случится, пока команда работает
    loop: 0, // самая долгая задержка цикла событий
  };
  const watchLoop = vi.fn(() => ({ maxMs: () => world.loop, stop: stopLoop }));
  const stopLoop = vi.fn();
  const calls = [];
  const logs = [];
  let id = 0;

  const winMan = {
    getActiveWindowId: vi.fn(() => world.active),
    getWindowById: vi.fn((hwnd) => {
      const w = world.windows[hwnd];
      return w ? { path: w.path, processId: w.processId, getTitle: () => w.title } : null;
    }),
    claudeWtWindowChoices: vi.fn(({ title }, { fresh = false } = {}) => {
      if (fresh && world.fresh !== undefined) return world.fresh;
      return world.sessions[title] ?? null;
    }),
  };
  const step = async (name, args, answer) => {
    calls.push([name, ...args]);
    await null;
    await world.on[name]?.();
    return answer();
  };
  const wezterm = {
    list: vi.fn((pid) => step('list', [pid], () => (
      world.listFails ?? { ok: true, out: JSON.stringify(world.panes ?? [{ pane_id: 0, title: '✳ demo' }]) }))),
    getText: vi.fn((pid, pane) => step('getText', [pid, pane], () => (
      world.textFails ?? { ok: true, out: world.raw ?? screen(world.box) }))),
    send: vi.fn((pid, pane, text, opts) => step('send', [pid, pane, text, opts], () => world.send())),
  };
  const answers = createAnswers({
    winMan, wezterm, log: (msg, level = 'info') => logs.push(`${level}: ${msg}`),
    now: () => world.time, randomId: () => `v${++id}`, watchLoop,
  });
  const sends = () => calls.filter(([name]) => name === 'send');
  /** Нажать по текущей версии, выждав паузу после прошлого шага. */
  const pressNow = (key) => {
    world.time += 500;
    return answers.press(key, answers.frame().version);
  };
  return { world, winMan, wezterm, calls, logs, answers, sends, pressNow, watchLoop, stopLoop };
}

/** Надписи клавиш; у пустой — ''. */
const labels = (frame) => frame.keys.map(({ svg }) => svg.match(/<text[^>]*>([^<]*)</)?.[1] ?? '');
const BLANK = ['', '', '', ''];

describe('frame', () => {
  it('вопросы по очереди, затем Enter, затем пусто', async () => {
    const { answers, world, pressNow } = setup();
    expect(answers.count).toBe(4);
    const first = answers.frame();
    expect(first.keys.map(({ key }) => key)).toEqual([1, 2, 3, 4]);
    expect(labels(first)).toEqual(['1a', '1b', '', '']);
    await pressNow(2);
    expect(labels(answers.frame())).toEqual(['2a', '2b', '2c', '']);
    await pressNow(1);
    expect(labels(answers.frame())).toEqual(['Enter', '', '', '']);
    world.box = '1b 2a';
    await pressNow(1);
    expect(labels(answers.frame())).toEqual(BLANK);
  });

  it('из пяти вариантов видны четыре', () => {
    const { answers, world } = setup();
    world.sessions.demo.choices = choices('c5', [Q(12, 'abcde')]);
    expect(labels(answers.frame())).toEqual(['12a', '12b', '12c', '12d']);
  });

  it('не WezTerm, нет окна, нет сессии или нет вопросов — пусто', () => {
    const { answers, world, winMan } = setup();
    world.active = 30;
    expect(labels(answers.frame())).toEqual(BLANK);
    expect(winMan.claudeWtWindowChoices).not.toHaveBeenCalled();
    world.active = 0;
    expect(labels(answers.frame())).toEqual(BLANK);
    world.active = 99;
    expect(labels(answers.frame())).toEqual(BLANK);
    world.active = 10;
    world.sessions.demo.choices = null;
    expect(labels(answers.frame())).toEqual(BLANK);
    delete world.sessions.demo;
    expect(labels(answers.frame())).toEqual(BLANK);
  });

  it.each([['active', false], ['question', false], [null, false], ['review', true], ['idle', true]])(
    'state %s — клавиши видны: %s',
    (state, visible) => {
      const { answers, world } = setup();
      world.sessions.demo.state = state;
      expect(labels(answers.frame())).toEqual(visible ? ['1a', '1b', '', ''] : BLANK);
    },
  );

  it('ушли в другое окно и вернулись — тот же вопрос', async () => {
    const { answers, world, pressNow } = setup();
    await pressNow(1);
    world.active = 20;
    expect(labels(answers.frame())).toEqual(['1a', '1b', '', '']);
    world.active = 10;
    expect(labels(answers.frame())).toEqual(['2a', '2b', '2c', '']);
  });

  it('новый choices.id с теми же вопросами — снова первый', async () => {
    const { answers, world, pressNow } = setup();
    await pressNow(1);
    world.sessions.demo.choices = choices('c2');
    expect(labels(answers.frame())).toEqual(['1a', '1b', '', '']);
  });

  it('помнит 100 сессий, забывает ту, что дольше не была активной', async () => {
    const { answers, world, pressNow } = setup();
    const show = (title) => {
      world.sessions[title] ??= session(`sess-${title}`, title);
      world.windows[10].title = title;
      return labels(answers.frame());
    };
    const answerFirst = async (title) => {
      show(title);
      world.panes = [{ pane_id: 0, title }];
      expect((await pressNow(1)).status).toBe(200);
    };
    await answerFirst('demo');
    await answerFirst('second');
    for (let i = 0; i < 98; i += 1) show(`s${i}`);
    // Память полна. demo снова активна, и дольше всех не была активной second.
    expect(show('demo')[0]).toBe('2a');
    show('one-more');
    expect(show('demo')[0]).toBe('2a');
    expect(show('second')[0]).toBe('1a');
  });

  it('версия прежняя, пока ничего не изменилось', () => {
    const { answers } = setup();
    expect(answers.frame()).toEqual(answers.frame());
  });

  it('версия меняется с окном, сессией, choices.id, шагом и state и не повторяется', async () => {
    const { answers, world, pressNow } = setup();
    const seen = [answers.frame().version];
    const changed = () => {
      const { version } = answers.frame();
      expect(seen).not.toContain(version);
      seen.push(version);
    };
    world.active = 20;
    changed();
    world.active = 10;
    changed();
    world.active = 30;
    changed();
    world.active = 10;
    changed();
    world.sessions.demo.sessionId = 'sess-new';
    changed();
    world.sessions.demo.choices = choices('c9');
    changed();
    world.sessions.demo.state = 'idle';
    changed();
    world.sessions.demo.state = 'active';
    changed();
    world.sessions.demo.state = 'idle';
    changed();
    await pressNow(1);
    changed();
  });

  it('чтение бросило исключение — пусто и одна строка на новый текст', () => {
    const { answers, winMan, logs } = setup();
    const before = answers.frame().version;
    const good = winMan.claudeWtWindowChoices.getMockImplementation();
    const fail = (text) => winMan.claudeWtWindowChoices.mockImplementation(() => { throw new Error(text); });
    fail('первый сбой');
    expect(labels(answers.frame())).toEqual(BLANK);
    expect(answers.frame().version).not.toBe(before);
    expect(logs).toHaveLength(1);
    expect(logs[0]).toContain('первый сбой');
    fail('второй сбой');
    answers.frame();
    answers.frame();
    expect(logs).toHaveLength(2);
    winMan.claudeWtWindowChoices.mockImplementation(good);
    expect(labels(answers.frame())).toEqual(['1a', '1b', '', '']);
  });

  it('опрос не читает экран и не просит свежего чтения', () => {
    const { answers, calls, winMan } = setup();
    answers.frame();
    expect(calls).toEqual([]);
    for (const [, opts] of winMan.claudeWtWindowChoices.mock.calls) expect(opts?.fresh ?? false).toBe(false);
  });
});

describe('press: печать', () => {
  it('ответ: list → getText → send вставкой, в теле следующий вопрос', async () => {
    const { answers, calls, winMan } = setup();
    const { version } = answers.frame();
    const { status, body } = await answers.press(2, version);
    expect(status).toBe(200);
    expect(calls).toEqual([['list', 42], ['getText', 42, 0], ['send', 42, 0, '1b ', { paste: true }]]);
    expect(labels(body)).toEqual(['2a', '2b', '2c', '']);
    expect(body).toEqual(answers.frame());
    expect(body).not.toHaveProperty('reason');
    expect(body.version).not.toBe(version);
    expect(winMan.claudeWtWindowChoices.mock.calls).toContainEqual([{ id: 10, title: 'demo' }, { fresh: true }]);
  });

  it('Enter: \\r без вставки, потом все клавиши пустые', async () => {
    const { world, sends, pressNow } = setup();
    world.sessions.demo.choices = choices('c1', [Q(7, 'ab')]);
    expect(labels((await pressNow(1)).body)).toEqual(['Enter', '', '', '']);
    world.box = '7a';
    const { status, body } = await pressNow(1);
    expect(status).toBe(200);
    expect(sends().at(-1)).toEqual(['send', 42, 0, '\r', { paste: false }]);
    expect(labels(body)).toEqual(BLANK);
  });

  it('review сменился на idle до нажатия — не отказ: спека разрешает оба', async () => {
    // Хук сам переводит review в idle через минуту, choices.id при этом прежний.
    const { answers, world } = setup();
    const { version } = answers.frame();
    world.sessions.demo.state = 'idle';
    expect((await answers.press(1, version)).status).toBe(200);
  });

  it('между последней проверкой активного окна и send нет ни одной микрозадачи', async () => {
    const { answers, winMan, wezterm, world } = setup();
    let gap = true;
    winMan.getActiveWindowId.mockImplementation(() => {
      gap = false;
      queueMicrotask(() => { gap = true; });
      return world.active;
    });
    let gapAtSend;
    const send = wezterm.send.getMockImplementation();
    wezterm.send.mockImplementation((...args) => {
      gapAtSend = gap;
      return send(...args);
    });
    expect((await answers.press(1, answers.frame().version)).status).toBe(200);
    expect(gapAtSend).toBe(false);
  });
});

describe('press: 409 без причины, wezterm не вызван', () => {
  const refusedQuietly = ({ status, body }, calls) => {
    expect(status).toBe(409);
    expect(body).not.toHaveProperty('reason');
    expect(body.keys).toHaveLength(4);
    expect(calls).toEqual([]);
  };

  it.each([['чужая', 'nope'], ['пустая', ''], ['отсутствующая', undefined]])('%s версия', async (_name, version) => {
    const { answers, calls } = setup();
    answers.frame();
    refusedQuietly(await answers.press(1, version), calls);
  });

  it('до первого опроса версии ещё нет', async () => {
    const { answers, calls } = setup();
    refusedQuietly(await answers.press(1, undefined), calls);
    refusedQuietly(await answers.press(1, null), calls);
  });

  it('старая версия, даже если вид вернулся к прежнему', async () => {
    const { answers, world, calls } = setup();
    const { version } = answers.frame();
    world.active = 20;
    answers.frame();
    world.active = 10;
    answers.frame();
    refusedQuietly(await answers.press(1, version), calls);
  });

  it.each([3, 4, 0, 5, 1.5, '1', undefined])('пустая или несуществующая клавиша %s', async (key) => {
    const { answers, calls } = setup();
    const { version } = answers.frame();
    refusedQuietly(await answers.press(key, version), calls);
    // Нажатие не принято в работу, поэтому версия прежняя.
    expect(answers.frame().version).toBe(version);
  });

  it('499 мс после шага — отказ, 500 мс — печатает', async () => {
    const { answers, world, calls, sends } = setup();
    const { body } = await answers.press(1, answers.frame().version);
    calls.length = 0;
    world.time += 499;
    refusedQuietly(await answers.press(1, body.version), calls);
    world.time += 1;
    expect((await answers.press(1, body.version)).status).toBe(200);
    expect(sends()).toEqual([['send', 42, 0, '2a ', { paste: true }]]);
  });

  it('дребезг после последнего ответа не нажимает Enter', async () => {
    const { answers, world, sends } = setup();
    world.sessions.demo.choices = choices('c1', [Q(1, 'ab')]);
    const { body } = await answers.press(1, answers.frame().version);
    world.box = '1a';
    expect(labels(body)[0]).toBe('Enter');
    expect((await answers.press(1, body.version)).status).toBe(409);
    expect(sends()).toHaveLength(1);
  });

  it('два одновременных нажатия с одной версией — один send', async () => {
    const { answers, sends } = setup();
    const { version } = answers.frame();
    const results = await Promise.all([answers.press(1, version), answers.press(2, version)]);
    expect(results.map(({ status }) => status)).toEqual([200, 409]);
    expect(results[1].body).not.toHaveProperty('reason');
    expect(sends()).toEqual([['send', 42, 0, '1a ', { paste: true }]]);
  });

  it('версия меняется до list; нажатие с новой, пока первое в работе, — отказ', async () => {
    const { answers, world, sends } = setup();
    const { version } = answers.frame();
    const during = [];
    for (const name of ['list', 'getText', 'send']) {
      world.on[name] = async () => {
        const frame = answers.frame();
        during.push(frame.version);
        expect(labels(frame)).toEqual(['1a', '1b', '', '']);
        world.time += 1000;
        const second = await answers.press(1, frame.version);
        expect(second.status).toBe(409);
        expect(second.body).not.toHaveProperty('reason');
      };
    }
    expect((await answers.press(1, version)).status).toBe(200);
    expect(during).toHaveLength(3);
    expect(new Set(during).size).toBe(1);
    expect(during[0]).not.toBe(version);
    expect(sends()).toHaveLength(1);
  });

  it('версия сменена синхронно, ещё до первого await', () => {
    const { answers } = setup();
    const { version } = answers.frame();
    answers.press(1, version);
    expect(answers.frame().version).not.toBe(version);
  });
});

describe('press: проверка не прошла — 409 с причиной, шаг прежний', () => {
  const cases = {
    'сменилось окно': ({ world }) => { world.active = 20; },
    'активного окна нет': ({ world }) => { world.active = 0; },
    'окно закрылось': ({ world }) => { delete world.windows[10]; },
    'окно уже не WezTerm': ({ world }) => { world.windows[10].path = 'C:\\x\\notepad.exe'; },
    'сменилась сессия': ({ world }) => { world.fresh = session('sess-new', 'demo'); },
    'новый choices.id': ({ world }) => { world.fresh = session('sess-demo', 'demo', { choices: choices('c2') }); },
    'вопросов больше нет': ({ world }) => { world.fresh = session('sess-demo', 'demo', { choices: null }); },
    'тот же id, но вопрос другой': ({ world }) => {
      world.fresh = session('sess-demo', 'demo', { choices: choices('c1', [Q(5, 'ab')]) });
    },
    'агент работает': ({ world }) => { world.fresh = session('sess-demo', 'demo', { state: 'active' }); },
    'агент спрашивает': ({ world }) => { world.fresh = session('sess-demo', 'demo', { state: 'question' }); },
    'state неизвестен': ({ world }) => { world.fresh = session('sess-demo', 'demo', { state: null }); },
    'свежее чтение вернуло null': ({ world }) => { world.fresh = null; },
    'свежее чтение бросило исключение': ({ winMan }) => {
      const good = winMan.claudeWtWindowChoices.getMockImplementation();
      winMan.claudeWtWindowChoices.mockImplementation((win, opts) => {
        if (opts?.fresh) throw new Error('сбой чтения sess-demo.state.json');
        return good(win, opts);
      });
    },
    'две панели': ({ world }) => {
      world.panes = [{ pane_id: 0, title: 'demo' }, { pane_id: 1, title: 'demo' }];
    },
    'чужой заголовок панели': ({ world }) => { world.panes = [{ pane_id: 0, title: '✳ чужая' }]; },
    'list не ответил': ({ world }) => { world.listFails = { ok: false, reason: 'list: таймаут' }; },
    'getText не ответил': ({ world }) => { world.textFails = { ok: false, reason: 'get-text: таймаут' }; },
    'list бросил исключение': ({ world }) => { world.on.list = () => { throw new Error('сбой'); }; },
    'вместо поля ввода диалог': ({ world }) => { world.box = null; },
    'на экране нет ни одной метки': ({ world }) => {
      world.raw = screen('', 'Совсем другой придуманный ответ другой сессии');
    },
    'окно сменилось, пока работал list': ({ world }) => { world.on.list = () => { world.active = 20; }; },
    'окно сменилось, пока читался экран': ({ world }) => { world.on.getText = () => { world.active = 20; }; },
  };

  it.each(Object.entries(cases))('%s', async (_name, change) => {
    const ctx = setup();
    const { answers, world, sends, logs } = ctx;
    const { version } = answers.frame();
    change(ctx);
    const { status, body } = await answers.press(1, version);
    expect(status).toBe(409);
    expect(body.reason).toEqual(expect.stringMatching(/\S/));
    expect(body.version).not.toBe(version);
    expect(body.keys).toHaveLength(4);
    expect(JSON.stringify(body)).not.toContain('sess-');
    expect(sends()).toEqual([]);
    expect(logs.some((l) => l.includes('sess-demo') && l.includes(body.reason))).toBe(true);

    // Вернули всё как было: шаг прежний, блокировки и паузы нет.
    const clean = setup().world;
    Object.assign(world, { ...clean, time: world.time, listFails: undefined, textFails: undefined, on: {} });
    ctx.winMan.claudeWtWindowChoices.mockImplementation(({ title }) => world.sessions[title] ?? null);
    const frame = answers.frame();
    expect(labels(frame)).toEqual(['1a', '1b', '', '']);
    expect((await answers.press(1, frame.version)).status).toBe(200);
    expect(sends()).toHaveLength(1);
  });

  it('окно сменилось ещё до проверок — wezterm не вызван вовсе', async () => {
    const { answers, world, calls } = setup();
    const { version } = answers.frame();
    world.active = 20;
    const { status, body } = await answers.press(1, version);
    expect(status).toBe(409);
    expect(body.reason).toMatch(/\S/);
    expect(calls).toEqual([]);
    // В теле — кнопки того окна, которое активно сейчас.
    expect(body.version).toBe(answers.frame().version);
  });

  it('Enter с пустым полем не отправляется, шаг остаётся Enter', async () => {
    const { answers, world, sends, pressNow } = setup();
    world.sessions.demo.choices = choices('c1', [Q(1, 'ab')]);
    await pressNow(1);
    world.box = '';
    const { status, body } = await pressNow(1);
    expect(status).toBe(409);
    expect(body.reason).toMatch(/\S/);
    expect(labels(answers.frame())).toEqual(['Enter', '', '', '']);
    expect(sends()).toHaveLength(1);
  });

  it('send вернул unknown: false — текст не ушёл, экран не перечитывается', async () => {
    const { answers, world, calls, logs } = setup();
    world.send = () => ({ ok: false, unknown: false, reason: 'нет сокета' });
    const { status, body } = await answers.press(1, answers.frame().version);
    expect(status).toBe(409);
    expect(body.reason).toMatch(/\S/);
    expect(logs.some((l) => l.includes('нет сокета'))).toBe(true);
    expect(labels(body)).toEqual(['1a', '1b', '', '']);
    expect(calls.map(([name]) => name)).toEqual(['list', 'getText', 'send']);
  });
});

describe('press: неясно, ушёл ли текст', () => {
  const unknown = () => ({ ok: false, unknown: true, reason: 'send-text: таймаут' });

  it('ответ виден в конце поля — следующий шаг, второго send нет', async () => {
    const { answers, world, calls } = setup();
    world.sessions.demo.choices = choices('c1', [Q(1, 'ab'), Q(12, 'ab')]);
    world.send = () => {
      world.box = 'набрано раньше 1\n  a';
      return unknown();
    };
    const { status, body } = await answers.press(1, answers.frame().version);
    expect(status).toBe(200);
    expect(labels(body)[0]).toBe('12a');
    expect(calls.map(([name]) => name)).toEqual(['list', 'getText', 'send', 'getText']);

    // Шаг сменился, значит и здесь 500 мс нажатия не принимаются.
    world.send = () => ({ ok: true });
    world.time += 499;
    expect((await answers.press(1, body.version)).status).toBe(409);
    world.time += 1;
    expect((await answers.press(1, body.version)).status).toBe(200);
  });

  it('Enter: поле стало пустым — готово', async () => {
    const { world, sends, pressNow } = setup();
    world.sessions.demo.choices = choices('c1', [Q(1, 'ab')]);
    await pressNow(1);
    world.box = '1a';
    world.send = () => {
      world.box = '';
      return unknown();
    };
    const { status, body } = await pressNow(1);
    expect(status).toBe(200);
    expect(labels(body)).toEqual(BLANK);
    expect(sends()).toHaveLength(2);
  });

  it.each([
    ['в поле другое', (world) => { world.box = '1b'; }],
    ['поле пустое', (world) => { world.box = ''; }],
    ['вместо поля диалог', (world) => { world.box = null; }],
    ['экран не прочитан', (world) => { world.textFails = { ok: false, reason: 'get-text: таймаут' }; }],
    ['чтение бросило исключение', (world) => { world.on.getText = () => { throw new Error('сбой'); }; }],
  ])('ответ: %s — 500, шаг прежний, один send и одно чтение', async (_name, after) => {
    const { answers, world, calls } = setup();
    world.send = () => {
      after(world);
      return unknown();
    };
    const { status, body } = await answers.press(1, answers.frame().version);
    expect(status).toBe(500);
    expect(body.reason).toMatch(/\S/);
    expect(labels(body)).toEqual(['1a', '1b', '', '']);
    expect(calls.map(([name]) => name)).toEqual(['list', 'getText', 'send', 'getText']);
  });

  it.each([['текст остался', '1a'], ['вместо поля диалог', null]])('Enter: %s — 500, шаг прежний', async (_name, box) => {
    const { world, pressNow, sends } = setup();
    world.sessions.demo.choices = choices('c1', [Q(1, 'ab')]);
    await pressNow(1);
    world.box = '1a';
    world.send = () => {
      world.box = box;
      return unknown();
    };
    const { status, body } = await pressNow(1);
    expect(status).toBe(500);
    expect(labels(body)).toEqual(['Enter', '', '', '']);
    expect(sends()).toHaveLength(2);
  });

  it('send бросил исключение — тоже неясно: одно чтение, без повтора', async () => {
    const { answers, world, calls } = setup();
    world.send = () => { throw new Error('сбой send sess-demo'); };
    const { status, body } = await answers.press(1, answers.frame().version);
    expect(status).toBe(500);
    expect(JSON.stringify(body)).not.toContain('sess-');
    expect(calls.map(([name]) => name)).toEqual(['list', 'getText', 'send', 'getText']);
  });

  it('двойное нажатие сразу после 500 не печатает второй раз', async () => {
    // Текст мог уйти. Пауза 500 мс действует и здесь, потом решает человек.
    const { answers, world, sends } = setup();
    world.send = unknown;
    const { body } = await answers.press(1, answers.frame().version);
    world.time += 499;
    const second = await answers.press(1, body.version);
    expect(second.status).toBe(409);
    expect(second.body).not.toHaveProperty('reason');
    expect(sends()).toHaveLength(1);
    world.time += 1;
    world.send = () => ({ ok: true });
    expect((await answers.press(1, body.version)).status).toBe(200);
  });
});

describe('press: внешний текст в http не уходит', () => {
  // Заголовок панели (`claude --resume <id>`) и stderr wezterm могут нести id
  // сессии и пути: в ответе им не место, в логе они нужны.
  const LEAK = 'claude --resume 00000000-1111-2222-3333-444444444444';
  const fail = { ok: false, reason: LEAK };

  it.each([
    ['заголовок панели', (world) => { world.panes = [{ pane_id: 0, title: LEAK }]; }, 409],
    ['list', (world) => { world.listFails = fail; }, 409],
    ['getText', (world) => { world.textFails = fail; }, 409],
    ['send, текст не ушёл', (world) => { world.send = () => ({ ...fail, unknown: false }); }, 409],
    ['send, неясно', (world) => { world.send = () => ({ ...fail, unknown: true }); }, 500],
  ])('%s', async (_name, change, expected) => {
    const { answers, world, logs } = setup();
    const { version } = answers.frame();
    change(world);
    const { status, body } = await answers.press(1, version);
    expect(status).toBe(expected);
    expect(body.reason).toMatch(/\S/);
    expect(JSON.stringify(body)).not.toContain('00000000');
    expect(logs.some((l) => l.includes(LEAK))).toBe(true);
  });
});

describe('press: пауза считается от готового ответа', () => {
  // Кадр для ответа читает V:, и диск может подвиснуть. Человек видит новый шаг
  // только после ответа, поэтому пауза раньше начинаться не может.
  const slowFrame = (ctx) => {
    const read = ctx.winMan.claudeWtWindowChoices.getMockImplementation();
    ctx.winMan.claudeWtWindowChoices.mockImplementation((win, opts) => {
      if (!opts?.fresh) ctx.world.time += 600;
      return read(win, opts);
    });
    return () => ctx.winMan.claudeWtWindowChoices.mockImplementation(read);
  };

  it.each([
    ['после шага Enter сразу не нажать', () => ({ ok: true }), 200],
    ['после 500 ответ сразу не повторить', () => ({ ok: false, unknown: true, reason: 'таймаут' }), 500],
  ])('%s', async (_name, send, expected) => {
    const ctx = setup();
    const { answers, world, sends } = ctx;
    world.sessions.demo.choices = choices('c1', [Q(1, 'ab')]);
    const { version } = answers.frame();
    world.send = send;
    const restore = slowFrame(ctx);
    const { status, body } = await answers.press(1, version);
    restore();
    expect(status).toBe(expected);

    world.send = () => ({ ok: true });
    world.box = 'набрано';
    expect((await answers.press(1, body.version)).status).toBe(409);
    expect(sends()).toHaveLength(1);
    world.time += 499;
    expect((await answers.press(1, body.version)).status).toBe(409);
    world.time += 1;
    expect((await answers.press(1, body.version)).status).toBe(200);
  });
});

describe('press: новый ответ во время send', () => {
  it.each([['опроса в это время не было', false], ['опрос был', true]])('%s — начинается с первого вопроса', async (_n, polled) => {
    const { answers, world } = setup();
    world.on.send = () => {
      world.sessions.demo.choices = choices('c2');
      if (polled) expect(labels(answers.frame())).toEqual(['1a', '1b', '', '']);
    };
    const { status, body } = await answers.press(1, answers.frame().version);
    expect(status).toBe(200);
    expect(labels(body)).toEqual(['1a', '1b', '', '']);
    expect(labels(answers.frame())).toEqual(['1a', '1b', '', '']);
  });

  it('окно сменилось во время send — шаг сдвинут у той сессии, в которую печатали', async () => {
    const { answers, world } = setup();
    world.on.send = () => {
      world.active = 20;
      answers.frame();
    };
    const { status, body } = await answers.press(1, answers.frame().version);
    expect(status).toBe(200);
    expect(labels(body)).toEqual(['1a', '1b', '', '']);
    world.active = 10;
    expect(labels(answers.frame())).toEqual(['2a', '2b', '2c', '']);
  });
});

describe('press: журнал', () => {
  it('до отправки и после неё: сессия, клавиша, текст, результат и время', async () => {
    const { answers, world, logs, wezterm } = setup();
    world.on.list = () => { world.time += 40; };
    world.on.getText = () => { world.time += 30; };
    world.on.send = () => { world.time += 50; };
    const send = wezterm.send.getMockImplementation();
    let before;
    wezterm.send.mockImplementation((...args) => {
      before = [...logs];
      return send(...args);
    });
    const { body } = await answers.press(2, answers.frame().version);
    expect(before).toHaveLength(1);
    for (const part of ['sess-demo', 'клавиша 2', '"1b "', 'list 40 мс', 'get-text 30 мс']) expect(before[0]).toContain(part);
    expect(logs).toHaveLength(2);
    for (const part of ['sess-demo', 'клавиша 2', '"1b "', 'отправлено', 'list 40 мс', 'get-text 30 мс', 'send 50 мс']) {
      expect(logs[1]).toContain(part);
    }
    expect(JSON.stringify(body)).not.toContain('sess-');
  });

  it('время проверки сессии и задержка цикла — в каждой строке, остальные поля прежние', async () => {
    const { answers, world, logs, winMan } = setup();
    const choicesOf = winMan.claudeWtWindowChoices.getMockImplementation();
    winMan.claudeWtWindowChoices.mockImplementation((win, opts) => {
      if (opts?.fresh) world.time += 15;
      return choicesOf(win, opts);
    });
    world.on.list = () => { world.time += 40; world.loop = 25; };
    world.on.send = () => { world.loop = 120; };
    await answers.press(1, answers.frame().version);
    expect(logs[0]).toMatch(/: отправляю \(check 15 мс, list 40 мс, get-text 0 мс, loop 25 мс\)$/);
    expect(logs[1]).toMatch(/: отправлено \(check 15 мс, list 40 мс, get-text 0 мс, send 0 мс, loop 120 мс\)$/);
  });

  it('при отказе проверки её время тоже видно', async () => {
    const { answers, world, logs } = setup();
    const { version } = answers.frame();
    world.active = 20;
    await answers.press(1, version);
    expect(logs[0]).toMatch(/отказ — активно другое окно \(check 0 мс, loop 0 мс\)$/);
  });

  it('за циклом следят только во время принятого нажатия', async () => {
    const { answers, world, watchLoop, stopLoop } = setup();
    const { version } = answers.frame();
    await answers.press(1, 'старая');
    expect(watchLoop).not.toHaveBeenCalled();
    world.on.list = () => expect(stopLoop).not.toHaveBeenCalled();
    await answers.press(1, version);
    expect(watchLoop).toHaveBeenCalledOnce();
    expect(stopLoop).toHaveBeenCalledOnce();
  });

  it('Enter в журнале — словом', async () => {
    const { world, logs, pressNow } = setup();
    world.sessions.demo.choices = choices('c1', [Q(1, 'ab')]);
    await pressNow(1);
    logs.length = 0;
    world.box = '1a';
    await pressNow(1);
    expect(logs).toHaveLength(2);
    for (const line of logs) expect(line).toContain('Enter');
  });
});
