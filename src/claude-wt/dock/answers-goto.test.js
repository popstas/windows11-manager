import { describe, it, expect, vi } from 'vitest';
import { createAnswers } from './answers.js';

// «Ждёт меня» на клавишах ответов. Всё внешнее подменено.
const WEZ = 'C:\\Program Files\\WezTerm\\wezterm-gui.exe';

function setup({ state = 'active', waiting, focusResult = { ok: true, foreground: true } } = {}) {
  const world = {
    time: 10_000,
    active: 10,
    state,
    waiting: waiting ?? [{ id: 'sess-old', label: 'old', at: 1 }, { id: 'sess-new', label: 'new', at: 5 }],
  };
  const logs = [];
  let id = 0;
  const winMan = {
    getActiveWindowId: vi.fn(() => world.active),
    getWindowById: vi.fn((hwnd) => (hwnd === 10
      ? { path: WEZ, processId: 42, getTitle: () => 'demo' }
      : hwnd === 20 ? { path: 'C:\\Windows\\notepad.exe', processId: 44, getTitle: () => 'x' } : null)),
    claudeWtWindowChoices: vi.fn(() => ({
      sessionId: 'sess-demo', title: 'demo', state: world.state, cwd: '/home/u/demo',
      commands: [{ label: 'log', text: '/worklog' }],
    })),
  };
  const dock = { waiting: vi.fn(() => world.waiting), resolveAt: vi.fn() };
  const focus = vi.fn(async () => focusResult);
  const wezterm = {
    list: vi.fn(async () => ({ ok: true, out: '' })), getText: vi.fn(async () => ({ ok: true, out: '' })), send: vi.fn(),
  };
  const answers = createAnswers({
    winMan, wezterm, log: (msg, level = 'info') => logs.push(`${level}: ${msg}`),
    now: () => world.time, randomId: () => `v${++id}`, defer: (fn) => fn(), dock, focus,
  });
  return { world, winMan, dock, focus, wezterm, answers, logs };
}

// Верхний ряд; клавиши 6 и 7 — в answers-deck.test.js.
const labels = (frame) => frame.keys.slice(0, 5).map(({ svg }) => [...svg.matchAll(/<text[^>]*>([^<]*)<\/text>/g)].map((m) => m[1]).join(' '));

describe('«Ждёт меня»', () => {
  it('агент активного окна работает — клавиша 1 «→ имя» самой давней ждущей, остальные пустые', () => {
    const { answers } = setup();
    expect(labels(answers.frame())).toEqual(['→ old', '', '', '', '']);
  });

  it('активное окно не сессия Claude — тоже видна', () => {
    const { answers, world } = setup();
    world.active = 20;
    expect(labels(answers.frame())[0]).toBe('→ old');
  });

  it('сессия активного окна пропускается', () => {
    const { answers, world } = setup();
    world.waiting = [{ id: 'sess-demo', label: 'demo', at: 1 }, { id: 'sess-new', label: 'new', at: 5 }];
    expect(labels(answers.frame())[0]).toBe('→ new');
  });

  it('ждущих нет — пусто', () => {
    const { answers } = setup({ waiting: [] });
    expect(labels(answers.frame())).toEqual(['', '', '', '', '']);
  });

  it('прочие состояния важнее: у сделанной сессии — её команды', () => {
    const { answers } = setup({ state: 'review' });
    expect(labels(answers.frame())[0]).toBe('log');
  });

  it('меню «ещё…» важнее', () => {
    const { answers, winMan } = setup();
    winMan.claudeWtSessions = vi.fn(() => ({ ok: true, sessions: [] }));
    winMan.getClaudeWtConfig = vi.fn(() => ({}));
    answers.more();
    expect(answers.frame().mode).toBe('menu');
  });

  it('смена ждущей меняет версию', () => {
    const { answers, world } = setup();
    const first = answers.frame().version;
    world.waiting = [{ id: 'sess-new', label: 'new', at: 5 }];
    expect(answers.frame().version).not.toBe(first);
  });

  it('нажатие поднимает окно той сессии, результат sent; второе по той же версии — 409', async () => {
    const { answers, focus, logs } = setup();
    const { version } = answers.frame();
    const res = await answers.press(1, version);
    expect(res.status).toBe(200);
    expect(res.body.queued).toBe(true);
    expect(focus).toHaveBeenCalledWith('sess-old');
    expect((await answers.result(version)).body).toEqual({ result: 'sent' });
    expect(logs.some((l) => l.includes('«ждёт меня» — поднята сессия sess-old'))).toBe(true);
    const again = await answers.press(1, version);
    expect(again.status).toBe(409);
    expect(focus).toHaveBeenCalledTimes(1);
  });

  it('окно не поднялось — refused с готовой фразой', async () => {
    const { answers } = setup({ focusResult: { ok: false, reason: 'no window' } });
    const { version } = answers.frame();
    await answers.press(1, version);
    expect((await answers.result(version)).body).toEqual({ result: 'refused', reason: 'окно сессии не поднялось' });
  });

  it('пустая клавиша и старая версия — 409 без подъёма', async () => {
    const { answers, focus } = setup();
    const { version } = answers.frame();
    expect((await answers.press(2, version)).status).toBe(409);
    expect((await answers.press(1, 'old')).status).toBe(409);
    expect(focus).not.toHaveBeenCalled();
  });

  it('без focus или без доски клавиши нет', () => {
    const { answers } = setup();
    const bare = createAnswers({
      winMan: { getActiveWindowId: () => 20, getWindowById: () => null }, wezterm: {}, log: () => {}, defer: (fn) => fn(),
    });
    expect(labels(bare.frame())[0]).toBe('');
    expect(labels(answers.frame())[0]).toBe('→ old');
  });

  it('сразу после принятого ответа клавиши нет: агент начал работу, палец ещё на клавише', async () => {
    const { answers, world } = setup({ state: 'review' });
    world.time = 50_000;
    const { version } = answers.frame();
    // Команда `log` уходит в очередь; печать подменена и не дойдёт, это неважно.
    await answers.press(1, version);
    await answers.result(version);
    world.state = 'active';
    world.time += 100;
    expect(labels(answers.frame())[0]).toBe('');
    world.time += 2000;
    expect(labels(answers.frame())[0]).toBe('→ old');
  });
});
