import { describe, it, expect, vi } from 'vitest';
import { createAnswers } from './answers.js';
import { createAnswerWindow } from './answer-window.js';
import { normalizeDockMenu } from './menu.js';

// Клавиши при активном окне Answer и клавиши 6 и 7. Всё внешнее подменено.
const WEZ = 'C:\\Program Files\\WezTerm\\wezterm-gui.exe';
const TERMINAL = 10;
const ANSWER = 77;

const view = (over = {}) => ({
  hwnd: ANSWER, boot: 'b1', seq: 1, id: 'sess-demo', view: 'choices', letters: ['a', 'b'],
  n: 1, ready: false, last: null, field: '', ...over,
});

function setup({ answerView = true, unread = vi.fn(() => 3) } = {}) {
  const world = { time: 10_000, active: TERMINAL, reply: { ok: true } };
  const logs = [];
  let id = 0;
  const winMan = {
    getActiveWindowId: vi.fn(() => world.active),
    getWindowById: vi.fn((hwnd) => (hwnd === TERMINAL ? { path: WEZ, processId: 42, getTitle: () => 'demo' } : null)),
    claudeWtWindowChoices: vi.fn(() => ({ sessionId: 'sess-demo', title: 'demo', state: 'review', commands: [{ label: 'log', text: '/worklog' }] })),
    claudeWtSessions: vi.fn(() => ({ ok: true, sessions: [{ id: 'sess-demo', cwd: '/home/u/demo', open: true, windowId: TERMINAL }] })),
    getClaudeWtConfig: vi.fn(() => ({ dockMenu: normalizeDockMenu({ timeoutMs: 10_000 }) })),
  };
  const sent = [];
  const picker = { send: vi.fn(async (message) => { sent.push(message); return world.reply; }) };
  const onChange = vi.fn();
  const answerWindow = createAnswerWindow({ winMan });
  const answers = createAnswers({
    winMan, wezterm: { list: vi.fn(), getText: vi.fn(), send: vi.fn() },
    log: (msg) => logs.push(msg), now: () => world.time, randomId: () => `v${++id}`,
    setTimer: () => ({}), clearTimer: () => {}, focus: vi.fn(), findZedExe: () => '',
    onChange, picker, unread, ...(answerView ? { answerWindow } : {}),
  });
  /** Активировать Answer с этим видом и дождаться конца паузы. */
  const show = (over) => {
    world.active = ANSWER;
    answerWindow.accept(view(over));
    const frame = answers.frame();
    world.time += 1000;
    return frame;
  };
  const press = async (key, frame, opts) => {
    const res = await answers.press(key, frame.version, opts);
    const outcome = res.body.queued ? (await answers.result(frame.version)).body : null;
    return { ...res, outcome };
  };
  return { world, answers, answerWindow, winMan, picker, sent, show, press, onChange, unread, logs };
}

const labels = (frame) => frame.keys.map(({ svg }) => [...svg.matchAll(/<text[^>]*>([^<.]*)<\/text>/g)].map((m) => m[1]).join(' '));
const blank = (svg) => !svg.includes('<text');

describe('клавиши 6 и 7 вне Answer', () => {
  it('список и Answer с числом непрочитанных; число пересчитывается раз в 5 с', () => {
    const { answers, world, unread } = setup();
    const frame = answers.frame();
    expect(frame.keys.map((k) => k.key)).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(labels(frame).slice(5)).toEqual(['', '3']);
    expect(frame.keys.slice(5).every((k) => !blank(k.svg))).toBe(true);
    world.time += 4999;
    answers.frame();
    expect(unread).toHaveBeenCalledTimes(1);
    world.time += 1;
    answers.frame();
    expect(unread).toHaveBeenCalledTimes(2);
  });

  it('круг: ноль — нет, больше 99 — 99', () => {
    expect(labels(setup({ unread: () => 0 }).answers.frame())[6]).toBe('');
    expect(labels(setup({ unread: () => 120 }).answers.frame())[6]).toBe('99');
  });

  it('нажатие шлёт просьбу открыть список или Answer, без boot и seq', async () => {
    const { answers, sent, press } = setup();
    expect((await press(6, answers.frame())).outcome).toEqual({ result: 'sent' });
    await press(7, answers.frame());
    expect(sent).toEqual([{ open: 'list' }, { open: 'answers' }]);
  });

  it('вида нет ни разу — клавиши 1–5 побайтно прежние (старый пикер)', () => {
    const before = setup({ answerView: false }).answers.frame().keys.slice(0, 5);
    expect(setup().answers.frame().keys.slice(0, 5)).toEqual(before);
  });
});

describe('клавиши в Answer', () => {
  it('варианты вопроса; нажатие и удержание несут boot и seq кадра, окна не читаются', async () => {
    const { show, press, sent, winMan } = setup();
    const frame = show({ seq: 7 });
    expect(labels(frame).slice(0, 5)).toEqual(['1a', '1b', '', '', '']);
    expect(frame.mode).toBeUndefined();
    expect((await press(2, frame)).outcome).toEqual({ result: 'sent' });
    expect(sent).toEqual([{ deck: { boot: 'b1', seq: 7, do: 'pick', arg: 'b' } }]);
    await press(1, show({ seq: 8 }), { hold: true });
    await press(6, show({ seq: 9 }), { hold: true });
    expect(sent.slice(1)).toEqual([
      { deck: { boot: 'b1', seq: 8, do: 'comment', arg: 'a' } },
      { deck: { boot: 'b1', seq: 9, do: 'end' } },
    ]);
    expect(winMan.claudeWtWindowChoices).not.toHaveBeenCalled();
  });

  it('одна версия — одно нажатие, пустая клавиша — 409', async () => {
    const { show, press, sent } = setup();
    const frame = show();
    expect((await press(3, frame)).status).toBe(409);
    await press(1, frame);
    expect((await press(1, frame)).status).toBe(409);
    expect(sent).toHaveLength(1);
  });

  it('пикер ответил 0 — refused и новый кадр', async () => {
    const { show, press, world, answers, onChange } = setup();
    const frame = show();
    world.reply = { ok: false, reason: 'пикер не принял' };
    expect((await press(1, frame)).outcome).toEqual({ result: 'refused', reason: 'пикер не принял' });
    expect(onChange).toHaveBeenCalled();
    expect(answers.frame().version).not.toBe(frame.version);
  });

  it('поздний отказ не сбрасывает кадр, который уже сменился', async () => {
    const { show, answers, picker, world } = setup();
    let reply;
    picker.send.mockImplementationOnce(() => new Promise((resolve) => { reply = resolve; }));
    const first = show();
    await answers.press(1, first.version);
    const next = show({ seq: 2 });
    reply({ ok: false, reason: 'пикер не принял' });
    expect((await answers.result(first.version)).body.result).toBe('refused');
    world.time += 1000;
    expect(answers.frame().version).toBe(next.version);
  });

  it('сразу после смены вида нажатие не проходит: дребезг не жмёт Enter', async () => {
    const { show, answers, answerWindow, world, sent } = setup();
    show();
    answerWindow.accept(view({ seq: 2, ready: true, last: 'a' }));
    const frame = answers.frame();
    expect(labels(frame)[0]).toBe('Enter');
    expect((await answers.press(1, frame.version)).status).toBe(409);
    world.time += 200;
    expect((await answers.press(1, answers.frame().version)).status).toBe(200);
    expect(sent).toHaveLength(1);
  });

  it('окно Answer ушло — ряд терминала; старый кадр Answer не нажать', async () => {
    const { show, world, answers, press, sent } = setup();
    const frame = show();
    world.active = TERMINAL;
    expect(labels(answers.frame())[0]).toBe('log');
    expect((await press(1, frame)).status).toBe(409);
    expect(sent).toEqual([]);
  });

  it('фокус сменился, а опроса ещё не было — по отставшему кадру не нажать, в обе стороны', async () => {
    const { show, world, answers, press, sent } = setup();
    const inAnswer = show();
    world.active = TERMINAL;
    const res = await press(1, inAnswer);
    expect(res.status).toBe(409);
    expect(res.body.version).not.toBe(inAnswer.version);
    const inTerminal = answers.frame();
    world.time += 1000;
    world.active = ANSWER;
    expect((await press(6, inTerminal)).status).toBe(409);
    expect(sent).toEqual([]);
  });

  it('«…» при вопросах — ряд действий и обратно; смена вида возвращает варианты', () => {
    const { show, answers, answerWindow, world } = setup();
    show();
    const opened = answers.more().body;
    expect(opened.mode).toBe('menu');
    expect(labels(opened).slice(0, 5)).toEqual(['', '', 'show', 'snooze', 'status']);
    world.time += 1000;
    expect(labels(answers.more().body)[0]).toBe('1a');
    answers.more();
    answerWindow.accept(view({ seq: 2 }));
    expect(labels(answers.frame())[0]).toBe('1a');
  });

  it('закрытая сессия: ряд действий по «…» без snooze и status, удержание клавиши 6 шлёт seen', async () => {
    const { show, answers, world, press, sent } = setup();
    show({ sessionClosed: true });
    const opened = answers.more().body;
    expect(labels(opened).slice(0, 5)).toEqual(['', '', 'show', '', '']);
    expect(opened.keys.slice(3, 5).every((k) => blank(k.svg))).toBe(true);
    world.time += 1000;
    expect((await press(4, opened)).status).toBe(409);
    expect((await press(6, opened, { hold: true })).outcome).toEqual({ result: 'sent' });
    expect(sent).toEqual([{ deck: { boot: 'b1', seq: 1, do: 'seen' } }]);
  });

  it('непрочитанная закрытая сессия (canSnooze: true): клавиша 4 — snooze, status пуст', async () => {
    const { show, press, sent } = setup();
    const frame = show({ view: 'none', letters: [], n: null, sessionClosed: true, canSnooze: true });
    expect(labels(frame).slice(0, 5)).toEqual(['', '', 'show', 'snooze', '']);
    expect(blank(frame.keys[4].svg)).toBe(true);
    expect((await press(4, frame)).outcome).toEqual({ result: 'sent' });
    expect(sent).toEqual([{ deck: { boot: 'b1', seq: 1, do: 'snooze' } }]);
  });

  it('сессия закрылась, пока Answer открыт, — новый кадр без лишних клавиш, и обратно', () => {
    const { show } = setup();
    const none = { view: 'none', letters: [], n: null };
    const live = show(none);
    const closed = show({ ...none, seq: 2, sessionClosed: true });
    expect(closed.version).not.toBe(live.version);
    expect(labels(closed).slice(0, 5)).toEqual(['', '', 'show', '', '']);
    expect(closed.keys[5].svg).not.toBe(live.keys[5].svg);
    const again = show({ ...none, seq: 3 });
    expect(again.keys).toEqual(live.keys);
  });

  it('кадр только для чтения: status пропадает и возвращается вместе с видом', () => {
    const { show } = setup();
    const none = { view: 'none', letters: [], n: null };
    const live = show(none);
    const readOnly = show({ ...none, seq: 2, readOnly: true });
    expect(readOnly.version).not.toBe(live.version);
    expect(labels(readOnly).slice(0, 5)).toEqual(['', '', 'show', 'snooze', '']);
    expect(blank(readOnly.keys[4].svg)).toBe(true);
    expect(show({ ...none, seq: 3 }).keys).toEqual(live.keys);
  });

  it('«…» при открытом поле ничего не меняет', () => {
    const { show, answers } = setup();
    const frame = show({ field: 'text' });
    expect(answers.more().body).toEqual(frame);
  });

  it.each([
    ['в нём другая сессия', ({ answerWindow }) => answerWindow.accept(view({ view: 'none', letters: [], n: null, seq: 2, id: 'sess-next' }))],
    ['Answer ушёл из фокуса', ({ world }) => { world.active = TERMINAL; }],
  ])('меню сессии из Answer: %s — пункт не нажать, меню закрывается', async (_name, move) => {
    const ctx = setup();
    ctx.show({ view: 'none', letters: [], n: null });
    const menu = ctx.answers.more().body;
    ctx.world.time += 1000;
    move(ctx);
    expect((await ctx.press(1, menu)).status).toBe(409);
    expect(ctx.answers.frame().mode).toBeUndefined();
    expect(ctx.sent).toEqual([]);
  });

  it('«…» у закрытой сессии без вопросов — меню сессии пустое: среди открытых её нет', () => {
    const { show, answers } = setup();
    show({ view: 'none', letters: [], n: null, id: 'sess-closed', sessionClosed: true });
    const menu = answers.more().body;
    expect(menu.mode).toBe('menu');
    expect(menu.keys.slice(0, 5).every((k) => blank(k.svg))).toBe(true);
  });

  it('без вопросов «…» — меню сессии из вида; клавиши 6 и 7 работают и при нём', async () => {
    const { show, answers, world, press, sent } = setup();
    show({ view: 'none', letters: [], n: null });
    const menu = answers.more().body;
    expect(menu.mode).toBe('menu');
    expect(labels(menu)[0]).toBe('show');
    world.time += 1000;
    expect((await press(7, menu)).outcome).toEqual({ result: 'sent' });
    expect(sent).toEqual([{ deck: { boot: 'b1', seq: 1, do: 'next' } }]);
  });
});
