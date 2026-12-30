import { describe, it, expect, vi } from 'vitest';
import { createAnswers } from './answers.js';
import { codexScreen, codexStatusScreen, collapsedCodexScreen } from '../fixtures/codex-screen.fixture.js';
import { agyScreen, scrolledAgyScreen } from '../fixtures/agy-screen.fixture.js';
import { createSessionAnswers } from './session-answers.js';
import { createReplyGuard } from './reply-guard.js';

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

function setup({ dock = null, replyGuard } = {}) {
  const world = {
    time: 10_000,
    timers: [], // таймеры возврата из меню и экрана скиллов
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
    screen,
    raw: undefined, // экран целиком, если он должен отличаться
    panes: undefined,
    send: () => ({ ok: true }), // получает отправленный текст
    // list | getText | send | sleep | fresh: что случится, пока это выполняется.
    // У всех, кроме fresh, это ожидание: промис уже отдан.
    on: {},
    start: {}, // list | getText | send: то же при синхронном запуске, до промиса
    loop: 0, // самая долгая задержка цикла событий
    copy: () => ({ ok: true }), // буфер обмена: получает текст
    keys: () => ({ ok: true }), // комбинация клавиш: получает комбинацию и hwnd
  };
  const watchLoop = vi.fn(() => ({ maxMs: () => world.loop, stop: stopLoop }));
  const stopLoop = vi.fn();
  const calls = [];
  const logs = [];
  const deferred = []; // отложенный запуск печати
  let id = 0;
  const randomId = vi.fn(() => `v${++id}`);
  const log = vi.fn((msg, level = 'info') => { logs.push(`${level}: ${msg}`); });

  const winMan = {
    getActiveWindowId: vi.fn(() => world.active),
    getWindowById: vi.fn((hwnd) => {
      const w = world.windows[hwnd];
      return w ? { path: w.path, processId: w.processId, getTitle: () => w.title } : null;
    }),
    claudeWtWindowChoices: vi.fn(({ title }, { fresh = false } = {}) => {
      if (fresh) world.on.fresh?.();
      if (fresh && world.fresh !== undefined) return world.fresh;
      return world.sessions[title] ?? null;
    }),
    claudeWtWindowSessions: (windows) => windows.flatMap(({ title }) => {
      const found = world.sessions[title];
      return found ? [{ sessionId: found.sessionId, vendor: found.vendor }] : [];
    }),
    // Сессии трекера для меню «ещё»: каталог есть — пункт terminal виден.
    claudeWtSessions: vi.fn(() => ({ ok: true, sessions: [{ id: 'sess-demo', cwd: '/home/u/demo', pr_url: '', vendor: '' }] })),
  };
  const wait = async (name, answer) => {
    await null;
    await world.on[name]?.();
    return answer();
  };
  const step = (name, args, answer) => {
    calls.push([name, ...args]);
    world.start[name]?.();
    return wait(name, answer);
  };
  const wezterm = {
    list: vi.fn((pid) => step('list', [pid], () => (
      world.listFails ?? { ok: true, out: JSON.stringify(world.panes ?? [{ pane_id: 0, title: '✳ demo' }]) }))),
    getText: vi.fn((pid, pane) => step('getText', [pid, pane], () => (
      world.textFails ?? { ok: true, out: world.raw ?? world.screen(world.box) }))),
    send: vi.fn((pid, pane, text, opts) => step('send', [pid, pane, text, opts], () => world.send(text))),
  };
  const sleep = vi.fn((ms) => {
    world.time += ms;
    return step('sleep', [ms], () => {});
  });
  const input = {
    copy: vi.fn(async (text) => { calls.push(['copy', text]); return world.copy(text); }),
    sendKeys: vi.fn(async (combo, hwnd) => { calls.push(['keys', combo, hwnd]); return world.keys(combo, hwnd); }),
  };
  const onChange = vi.fn();
  const setTimer = vi.fn((fn, ms) => {
    const t = { fn, at: world.time + ms, cleared: false, unref: vi.fn() };
    world.timers.push(t);
    return t;
  });
  const clearTimer = vi.fn((t) => { if (t) t.cleared = true; });
  const answers = createAnswers({
    winMan, wezterm, log, now: () => world.time, randomId, watchLoop, sleep, defer: (fn) => deferred.push(fn), input,
    onChange, setTimer, clearTimer, dock, openers: {}, findZedExe: () => '',
    replyGuard,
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
  const sends = () => calls.filter(([name]) => name === 'send');
  /** Запустить отложенную печать. Закончится она позже, см. `result` и `settle`. */
  const flush = () => { for (const fn of deferred.splice(0)) fn(); };
  /** Запустить печать и дать ей дойти до конца: так видно и то, что не напечаталось. */
  const settle = async () => {
    flush();
    await new Promise((resolve) => setImmediate(resolve));
  };
  /** Результат нажатия, которое очередь помнит. */
  const outcomeOf = async (version) => {
    const { status, body } = await answers.result(version);
    expect(status).toBe(200);
    return body;
  };
  /** Нажать и дождаться конца печати. Нажатие не принято — `outcome` равен null. */
  const pressDone = async (key, version = answers.frame().version) => {
    const accepted = await answers.press(key, version);
    flush();
    const outcome = accepted.status === 200 ? await outcomeOf(version) : null;
    return { accepted, outcome, frame: answers.frame() };
  };
  /** Нажать по текущей версии, выждав самую долгую паузу после прошлого шага. */
  const pressNow = (key) => {
    world.time += 1000;
    return pressDone(key);
  };
  /**
   * Принять нажатия подряд, без печати: между ними проходит `gap` мс.
   * Возвращает их версии и последний принятый кадр.
   */
  const pressSeries = async (keys, gap = 100) => {
    const versions = [];
    let body = answers.frame();
    for (const key of keys) {
      if (versions.length) world.time += gap;
      versions.push(body.version);
      const accepted = await answers.press(key, body.version);
      expect(accepted.status).toBe(200);
      ({ body } = accepted);
    }
    return { versions, body };
  };
  /** Печать до конца и результаты всех нажатий по порядку. */
  const finish = (versions) => {
    flush();
    return Promise.all(versions.map(outcomeOf));
  };
  return {
    world, winMan, wezterm, calls, logs, log, randomId, answers, watchLoop, stopLoop, sleep, input,
    sends, flush, settle, outcomeOf, pressDone, pressNow, pressSeries, finish, onChange, tick,
  };
}

/** Надписи клавиш; у пустой — ''. */
// Пункт диалога рисуется несколькими <text> (номер и строки текста): они
// склеиваются пробелом.
// Верхний ряд; клавиши 6 и 7 — в answers-deck.test.js.
const labels = (frame) => frame.keys.slice(0, 5).map(({ svg }) => [...svg.matchAll(/<text[^>]*>([^<]*)</g)].map((m) => m[1]).join(' '));
const BLANK = ['', '', '', '', ''];

const SENT = { result: 'sent' };
const REFUSED = { result: 'refused', reason: expect.stringMatching(/\S/) };
const UNCLEAR = { result: 'unclear', reason: expect.stringMatching(/\S/) };

describe('Codex reply guard shared by Answer and StreamDock', () => {
  function bothSetup() {
    const replyGuard = createReplyGuard();
    const ctx = setup({ replyGuard });
    const { world, winMan, wezterm } = ctx;
    Object.assign(world.sessions.demo, {
      vendor: 'codex', source: 'codex-choices', turnId: 'c1', turnAt: 100,
      choices: choices('c1', [Q(1, 'ab')]),
    });
    world.screen = (text) => codexScreen(text, LINE);
    world.send = (text) => { world.box = text === '\r' ? '' : world.box + text; return { ok: true }; };
    winMan.getClaudeWtConfig = () => ({ progressDir: 'p' });
    winMan.claudeWtSessions = () => ({ ok: true, sessions: [{
      id: 'sess-demo', title: 'demo', label: 'demo', windowId: 10, open: true,
      agentState: 'review', agentAsks: true, agentSeen: false, lastActivity: 100,
    }] });
    const picker = createSessionAnswers({
      winMan, wezterm, replyGuard, readAsked: () => null,
      now: () => world.time, sleep: async (ms) => { world.time += ms; },
    });
    const pickerPress = async (frame) => {
      const shown = frame ?? await picker.frame('sess-demo');
      return shown.kind === 'choices'
        ? picker.press({ id: 'sess-demo', version: shown.version, picks: [{ n: 1, letter: 'a' }] }) : null;
    };
    return { ...ctx, picker, pickerPress };
  }

  it.each(['picker first', 'dock first'])('%s prevents a second interface from submitting the same published turn', async (order) => {
    const ctx = bothSetup();
    const { picker, pickerPress, pressNow, sends } = ctx;
    const frame = await picker.frame('sess-demo');
    if (order === 'picker first') {
      expect((await pickerPress(frame)).body.result).toBe('sent');
      await pressNow(1);
    } else {
      expect((await pressNow(1)).outcome).toEqual(SENT);
      expect((await pressNow(1)).outcome).toEqual(SENT);
      await pickerPress(frame);
    }
    expect(sends()).toHaveLength(2);
  });

  it.each(['picker first', 'dock first'])('%s shares an unknown outcome with the other interface', async (order) => {
    const { world, pickerPress, pressNow, sends } = bothSetup();
    world.send = () => ({ ok: false, unknown: true, reason: 'timeout' });
    if (order === 'picker first') {
      expect((await pickerPress()).body.result).toBe('unclear');
      await pressNow(1);
    } else {
      expect((await pressNow(1)).outcome).toEqual(UNCLEAR);
      await pickerPress();
    }
    expect(sends()).toHaveLength(1);
  });

  it('a later turn can acquire the shared guard', async () => {
    const { world, pickerPress, pressNow, sends } = bothSetup();
    expect((await pickerPress()).body.result).toBe('sent');
    Object.assign(world.sessions.demo, { turnId: 'c2', choices: choices('c2', [Q(1, 'ab')]) });
    expect((await pressNow(1)).outcome).toEqual(SENT);
    expect((await pressNow(1)).outcome).toEqual(SENT);
    expect(sends()).toHaveLength(4);
  });

  it('a stale frame cannot erase protection for a later submitted turn', async () => {
    const { world, picker, pickerPress, pressNow, sends } = bothSetup();
    const old = await picker.frame('sess-demo');
    await pressNow(1);
    await pressNow(1);
    Object.assign(world.sessions.demo, { turnId: 'c2', choices: choices('c2', [Q(1, 'ab')]) });
    await pressNow(1);
    await pressNow(1);
    expect(sends()).toHaveLength(4);
    await pickerPress(old);
    await pickerPress();
    expect(sends()).toHaveLength(4);
  });

  it('an in-flight picker operation excludes a simultaneous dock paste', async () => {
    const { world, picker, pickerPress, pressNow, sends } = bothSetup();
    const frame = await picker.frame('sess-demo');
    let release;
    world.on.list = () => new Promise((resolve) => { release = resolve; });
    const pending = pickerPress(frame);
    await new Promise((resolve) => setImmediate(resolve));
    world.on.list = undefined;
    await pressNow(1);
    release();
    expect((await pending).body.result).toBe('sent');
    expect(sends()).toHaveLength(2);
  });
});

describe('agy StreamDock & shared replyGuard delivery', () => {
  function agyDockSetup(over = {}) {
    const replyGuard = createReplyGuard();
    const ctx = setup({ replyGuard });
    const { world, winMan, wezterm } = ctx;
    Object.assign(world.sessions.demo, { vendor: 'agy', source: 'agy', turnId: 'c1', turnAt: 100.2 }, over);
    world.screen = (text) => agyScreen(text, LINE);
    world.send = (text) => {
      world.box = text === '\r' ? '' : world.box + text;
      return { ok: true };
    };
    winMan.getClaudeWtConfig = () => ({ progressDir: 'p' });
    winMan.claudeWtSessions = () => ({ ok: true, sessions: [{
      id: 'sess-demo', title: 'demo', label: 'demo', windowId: 10, open: true,
      agentState: 'review', agentAsks: true, agentSeen: false, lastActivity: 100,
    }] });
    const picker = createSessionAnswers({
      winMan, wezterm, replyGuard, readAsked: () => null,
      now: () => world.time, sleep: async (ms) => { world.time += ms; },
    });
    return { ...ctx, picker };
  }

  it('доска печатает 1a → 2b → Enter в поле agy с проверкой серии и ухода текста', async () => {
    const { pressNow, sends } = agyDockSetup();
    expect((await pressNow(1)).outcome).toEqual(SENT);
    expect((await pressNow(2)).outcome).toEqual(SENT);
    expect((await pressNow(2)).outcome).toEqual(SENT);
    expect(sends().map(([, , , text]) => text)).toEqual(['1a ', '2b ', '\r']);
  });

  it('смена вендора в окне (agy -> codex) не даёт печатать', async () => {
    const ctx2 = agyDockSetup();
    ctx2.answers.frame();
    ctx2.world.sessions.demo.vendor = 'codex';
    ctx2.world.sessions.demo.source = 'codex-choices';
    expect((await ctx2.pressNow(1)).outcome.result).toBe('refused');
    expect(ctx2.sends()).toHaveLength(0);
  });

  it('общий replyGuard защищает agy от двойной отправки из пикера и доски', async () => {
    const { picker, pressNow, sends } = agyDockSetup({ choices: choices('c1', [Q(1, 'ab')]) });
    const frame = await picker.frame('sess-demo');
    expect((await picker.press({ id: 'sess-demo', version: frame.version, picks: [{ n: 1, letter: 'a' }] })).body.result).toBe('sent');
    await pressNow(1);
    expect(sends()).toHaveLength(2);
  });

  it('команда на чистой agy-сессии (turnId: "") и свободный вопрос («да») работают на доске', async () => {
    const ctx = agyDockSetup({
      state: 'idle', choices: null, turnId: '', turnAt: 0, freeQuestion: false,
      commands: [{ label: 'brs', text: '/brainstorming' }],
    });
    expect((await ctx.pressNow(1)).outcome).toEqual(SENT);
    expect(ctx.sends().map(([, , , text]) => text)).toEqual(['/brainstorming\n']);

    const ctx2 = agyDockSetup({
      state: 'review', choices: null, turnId: 't-free', turnAt: 101, freeQuestion: true, commands: [],
    });
    expect((await ctx2.pressNow(1)).outcome).toEqual(SENT);
    expect(ctx2.sends().map(([, , , text]) => text)).toEqual(['да', '\r']);
  });
});

describe('Codex StreamDock delivery', () => {
  function codexSetup(over = {}) {
    const ctx = setup();
    const { world } = ctx;
    Object.assign(world.sessions.demo, { vendor: 'codex', source: 'codex-choices', turnId: 'c1', turnAt: 100.2 }, over);
    world.screen = (text) => codexScreen(text, LINE);
    world.send = (text) => {
      world.box = text === '\r' ? '' : world.box + text;
      return { ok: true };
    };
    return ctx;
  }

  it('1a then 2b then separate Enter verifies the whole own draft even after pauses', async () => {
    const { pressNow, sends } = codexSetup();
    expect((await pressNow(1)).outcome).toEqual(SENT);
    expect((await pressNow(2)).outcome).toEqual(SENT);
    expect((await pressNow(2)).outcome).toEqual(SENT);
    expect(sends().map(([, , , text]) => text)).toEqual(['1a ', '2b ', '\r']);
  });

  it('queued 1a 2b Enter uses the same Codex parser for every step', async () => {
    const { world, pressSeries, finish, sends, answers } = codexSetup();
    answers.frame();
    world.time += 1000;
    const { versions } = await pressSeries([1, 2, 2], 1000);
    expect(await finish(versions)).toEqual([SENT, SENT, SENT]);
    expect(sends().map(([, , , text]) => text)).toEqual(['1a ', '2b ', '\r']);
  });

  it('неизвестный агент на доске: нажатие ответа — refused «агент zzz не поддерживается»', async () => {
    const { pressNow, sends } = codexSetup({ vendor: 'zzz', source: undefined, turnId: undefined });
    expect((await pressNow(1)).outcome).toEqual({ result: 'refused', reason: 'агент zzz не поддерживается' });
    expect(sends()).toEqual([]);
  });

  it('refuses the legacy Claude screen for an indexed Codex session', async () => {
    const { world, pressNow, sends } = codexSetup();
    world.screen = screen;
    expect((await pressNow(1)).outcome).toEqual(REFUSED);
    expect(sends()).toEqual([]);
  });

  it('leaves a foreign initial draft intact for auto-Enter reply', async () => {
    const { world, pressNow, sends } = codexSetup({ choices: null, freeQuestion: true });
    world.box = 'My draft';
    expect((await pressNow(1)).outcome).toEqual({ result: 'refused', reason: 'поле ввода не пустое' });
    expect(sends()).toEqual([]);
    expect(world.box).toBe('My draft');
  });

  it('appends 1a and 2b alongside manual edits and sends standalone Enter', async () => {
    const { world, pressNow, sends } = codexSetup();
    world.box = 'My draft ';
    expect((await pressNow(1)).outcome).toEqual(SENT);
    world.box += 'manual ';
    expect((await pressNow(2)).outcome).toEqual(SENT);
    world.box += 'tail';
    expect((await pressNow(2)).outcome).toEqual(SENT);
    expect(sends().map(([, , , text]) => text)).toEqual(['1a ', '2b ', '\r']);
  });

  it('short free reply verifies insertion, sends Enter once and confirms empty input', async () => {
    const { pressNow, sends } = codexSetup({ choices: null, freeQuestion: true });
    expect((await pressNow(1)).outcome).toEqual(SENT);
    expect(sends().map(([, , , text]) => text)).toEqual(['да', '\r']);
  });

  it('a delivered short reply is not sent again while the same turn is published', async () => {
    const { world, pressNow, sends } = codexSetup({ choices: null, freeQuestion: true });
    expect((await pressNow(1)).outcome).toEqual(SENT);
    world.time += 10000;
    await pressNow(1);
    expect(sends()).toHaveLength(2);
  });

  it('a paste that never appears times out without Enter or a later retry', async () => {
    const { world, pressNow, sends } = codexSetup({ choices: null, freeQuestion: true });
    world.send = () => ({ ok: true });
    expect((await pressNow(1)).outcome).toEqual(UNCLEAR);
    world.time += 10000;
    await pressNow(1);
    expect(sends()).toHaveLength(1);
  });

  it('Enter keeping a draft is unclear and cannot be sent again', async () => {
    const { world, pressNow, sends } = codexSetup({ choices: null, freeQuestion: true });
    world.send = (text) => {
      if (text !== '\r') world.box += text;
      return { ok: true };
    };
    expect((await pressNow(1)).outcome).toEqual(UNCLEAR);
    world.time += 10000;
    await pressNow(1);
    expect(sends()).toHaveLength(2);
  });

  it('series verify the live status footer after inserting 1a and 2b', async () => {
    const { world, pressNow, sends } = codexSetup();
    const original = world.send;
    world.send = (text) => {
      const result = original(text);
      world.screen = (box) => codexStatusScreen(box, LINE);
      return result;
    };
    expect((await pressNow(1)).outcome).toEqual(SENT);
    expect((await pressNow(2)).outcome).toEqual(SENT);
    expect((await pressNow(2)).outcome).toEqual(SENT);
    expect(sends().map(([, , , text]) => text)).toEqual(['1a ', '2b ', '\r']);
  });

  it('known refusal without a paste allows another deliberate choice after the screen is fixed', async () => {
    const { world, pressNow, sends } = codexSetup();
    world.raw = codexScreen('', LINE).split('\n').slice(0, 4).join('\n');
    expect((await pressNow(1)).outcome).toEqual(REFUSED);
    expect(sends()).toEqual([]);
    world.raw = undefined;
    world.screen = (box) => codexStatusScreen(box, LINE);
    expect((await pressNow(1)).outcome).toEqual(SENT);
    expect(sends()).toHaveLength(1);
  });

  it.each([
    ['pane changed', (world) => { world.panes = [{ pane_id: 1, title: 'demo' }]; }],
    ['version changed', (world) => { world.sessions.demo = { ...world.sessions.demo, turnId: 'next' }; }],
    ['manual edit', (world) => { world.box += 'foreign'; }],
    ['character dropped', (world) => { world.box = world.box.slice(0, -1); }],
    ['collapsed', (world) => { world.raw = collapsedCodexScreen(LINE); }],
  ])('%s after a reply insertion never presses Enter', async (_name, change) => {
    const { world, pressNow, sends } = codexSetup({ choices: null, freeQuestion: true });
    const original = world.send;
    world.send = (text) => {
      const result = original(text);
      change(world);
      return result;
    };
    // A multi-word reply keeps the check unambiguous when a character is dropped.
    const key = _name === 'character dropped' ? 2 : 1;
    expect((await pressNow(key)).outcome).toEqual(UNCLEAR);
    expect(sends()).toHaveLength(1);
  });

  it('uncertain insertion cannot be retried after the usual debounce expires', async () => {
    const { world, pressNow, sends } = codexSetup({ choices: null, freeQuestion: true });
    world.send = () => ({ ok: false, unknown: true, reason: 'timeout' });
    expect((await pressNow(1)).outcome).toEqual(UNCLEAR);
    world.time += 10000;
    await pressNow(1);
    expect(sends()).toHaveLength(1);
  });

  it('a new turn before printing refuses a stale short reply', async () => {
    const { world, answers, pressDone, sends } = codexSetup({ choices: null, freeQuestion: true });
    const { version } = answers.frame();
    world.time += 1000;
    world.sessions.demo.turnId = 'next';
    expect((await pressDone(1, version)).outcome).toEqual(REFUSED);
    expect(sends()).toEqual([]);
  });

  it('two presses on one version paste only once', async () => {
    const { world, answers, flush, outcomeOf, sends } = codexSetup();
    const { version } = answers.frame();
    world.time += 1000;
    expect((await answers.press(1, version)).status).toBe(200);
    expect((await answers.press(1, version)).status).toBe(409);
    flush();
    expect(await outcomeOf(version)).toEqual(SENT);
    expect(sends()).toHaveLength(1);
  });

  it('Codex source missing its indexed vendor cannot fall through to Claude', async () => {
    const { world, pressNow, sends } = codexSetup();
    delete world.sessions.demo.vendor;
    world.screen = screen;
    await pressNow(1);
    expect(sends()).toEqual([]);
  });

  it.each(['window', 'process'])('a mid-press %s change refuses before send in Codex', async (what) => {
    const { world, pressNow, sends } = codexSetup();
    world.on.getText = () => {
      if (what === 'window') world.active = 20;
      else world.windows[10].processId = 50;
    };
    expect((await pressNow(1)).outcome).toEqual(REFUSED);
    expect(sends()).toEqual([]);
  });

  it('soft wrap inside a reply presses Enter, while an extra or dropped character stays unclear', async () => {
    const wrapped = codexSetup({ choices: null, freeQuestion: true });
    wrapped.world.send = (text) => {
      if (text !== '\r') wrapped.world.box = 'д\nа';
      else wrapped.world.box = '';
      return { ok: true };
    };
    expect((await wrapped.pressNow(1)).outcome).toEqual(SENT);
    expect(wrapped.sends().map(([, , , text]) => text)).toEqual(['да', '\r']);

    const altered = codexSetup({ choices: null, freeQuestion: true });
    altered.world.send = (text) => {
      if (text !== '\r') altered.world.box = 'д\nа!';
      return { ok: true };
    };
    expect((await altered.pressNow(1)).outcome).toEqual(UNCLEAR);
    expect(altered.sends()).toHaveLength(1);
  });

  it.each(['short reply', 'series'])('hook state can disappear after Enter: %s', async (kind) => {
    const { world, winMan, pressNow } = codexSetup(kind === 'short reply'
      ? { choices: null, freeQuestion: true } : { choices: choices('c1', [Q(1, 'ab')]) });
    winMan.claudeWtWindowSessions = () => [{ sessionId: 'sess-demo', vendor: 'codex' }];
    const original = world.send;
    world.send = (text) => {
      const result = original(text);
      if (text === '\r') world.fresh = null;
      return result;
    };
    expect((await pressNow(1)).outcome).toEqual(SENT);
    if (kind === 'series') expect((await pressNow(1)).outcome).toEqual(SENT);
  });
});

describe('StreamDock manual-typing parity for agy and codex', () => {
  const bottomScrolledAgyScreen = (output = '') => {
    const s = scrolledAgyScreen(output).replace(
      '  в плашку или нет\n\u001b[38;5;23m─',
      '  \u001b[38;5;246m↓ 3 more lines\u001b[39m\n\u001b[38;5;23m─',
    );
    expect(s).toContain('↓ 3 more lines');
    return s;
  };

  function vendorSetup(vendor, over = {}) {
    const replyGuard = createReplyGuard();
    const ctx = setup({ replyGuard });
    const { world, winMan, wezterm } = ctx;
    const source = vendor === 'agy' ? 'agy' : 'codex-choices';
    Object.assign(world.sessions.demo, { vendor, source, turnId: 'c1', turnAt: 100.2 }, over);
    world.screen = (text) => (vendor === 'agy' ? agyScreen(text, LINE) : codexScreen(text, LINE));
    world.send = (text) => {
      world.box = text === '\r' ? '' : world.box + text;
      return { ok: true };
    };
    winMan.getClaudeWtConfig = () => ({ progressDir: 'p', dockDictation: 'ctrl+space' });
    winMan.claudeWtSessions = () => ({ ok: true, sessions: [{
      id: 'sess-demo', title: 'demo', label: 'demo', windowId: 10, open: true,
      agentState: 'review', agentAsks: true, agentSeen: false, lastActivity: 100,
    }] });
    const picker = createSessionAnswers({
      winMan, wezterm, replyGuard, readAsked: () => null,
      now: () => world.time, sleep: async (ms) => { world.time += ms; },
    });
    const hold = async (key) => {
      world.time += 1000;
      const { version } = ctx.answers.frame();
      const accepted = await ctx.answers.press(key, version, { hold: true });
      ctx.flush();
      return { accepted, outcome: accepted.status === 200 ? await ctx.outcomeOf(version) : null };
    };
    return { ...ctx, replyGuard, picker, hold };
  }

  describe.each(['agy', 'codex'])('%s', (vendor) => {
    it('appends 1a to a pre-existing manual draft', async () => {
      const { world, pressNow, sends } = vendorSetup(vendor);
      world.box = 'Мой черновик ';
      expect((await pressNow(1)).outcome).toEqual(SENT);
      expect(sends().map(([, , , text]) => text)).toEqual(['1a ']);
      expect(world.box).toBe('Мой черновик 1a ');
    });

    it('allows manual edits between 1a, 2b and standalone Enter, then locks turn in replyGuard and answeredTurns', async () => {
      const { world, pressNow, sends, answers, replyGuard, picker } = vendorSetup(vendor);
      world.box = 'Черновик: ';
      expect((await pressNow(1)).outcome).toEqual(SENT);
      world.box += 'уточнение ';
      expect((await pressNow(2)).outcome).toEqual(SENT);
      world.box += 'и ещё';
      expect((await pressNow(2)).outcome).toEqual(SENT);
      expect(sends().map(([, , , text]) => text)).toEqual(['1a ', '2b ', '\r']);
      expect(replyGuard.state('sess-demo', 'c1')).toBe('sent');
      world.time += 10_000;
      expect(labels(answers.frame())).toEqual(BLANK);
      const pickerFrame = await picker.frame('sess-demo');
      expect(pickerFrame.kind).toBe('none');
    });

    it('sends fast queued 1a 2b Enter with pre-existing manual draft', async () => {
      const { world, pressSeries, finish, sends, answers } = vendorSetup(vendor);
      world.box = 'Контекст: ';
      answers.frame();
      world.time += 1000;
      const { versions } = await pressSeries([1, 2, 2], 1000);
      expect(await finish(versions)).toEqual([SENT, SENT, SENT]);
      expect(sends().map(([, , , text]) => text)).toEqual(['1a ', '2b ', '\r']);
    });

    it('simultaneous typing during option does not cause unclear or hide keys', async () => {
      const { world, pressNow, answers, replyGuard } = vendorSetup(vendor);
      world.box = 'Набираю ';
      world.on.getText = () => { world.box += 'ещё '; };
      const res = await pressNow(1);
      expect(res.outcome).toEqual(SENT);
      expect(replyGuard.state('sess-demo', 'c1')).toBeNull();
      expect(labels(answers.frame())).toEqual(['2a', '2b', '2c', '', '']);
    });

    it('repeat-skill → Enter with manual prefix sends \\r and marks turn in replyGuard and answeredTurns', async () => {
      const { world, pressNow, sends, answers, replyGuard, picker } = vendorSetup(vendor, {
        choices: null,
        commands: [{ label: 'brs', text: '/brainstorming' }],
      });
      world.box = 'Мой текст ';
      expect((await pressNow(1)).outcome).toEqual(SENT);
      expect(world.box).toBe('Мой текст /brainstorming\n');
      expect(replyGuard.state('sess-demo', 'c1')).toBeNull();

      expect((await pressNow(1)).outcome).toEqual(SENT);
      expect(sends().map(([, , , text, opts]) => [text, opts])).toEqual([
        ['/brainstorming\n', { paste: true }],
        ['\r', { paste: false }],
      ]);
      expect(replyGuard.state('sess-demo', 'c1')).toBe('sent');
      world.time += 10_000;
      expect(labels(answers.frame())).toEqual(BLANK);
      // Picker cannot submit a review note on the same submitted turn either.
      const pickerFrame = await picker.frame('sess-demo');
      expect(pickerFrame.kind).toBe('none');
    });

    it('hold-on-skill (submit: true) during questions (amid) refuses non-empty field before non-submit branch', async () => {
      const { world, answers, hold, sends } = vendorSetup(vendor, {
        commands: [{ label: 'brs', text: '/brainstorming' }],
      });
      world.box = 'Черновик';
      answers.more();
      const { outcome } = await hold(1);
      expect(outcome).toEqual({ result: 'refused', reason: 'поле ввода не пустое' });
      expect(sends()).toEqual([]);
    });

    it('non-submit skill during questions (amid) works with non-empty field and still checks hasMark above box', async () => {
      const { world, answers, pressNow, sends } = vendorSetup(vendor, {
        commands: [{ label: 'brs', text: '/brainstorming' }],
      });
      world.box = 'Черновик ';
      answers.more();
      expect((await pressNow(1)).outcome).toEqual(SENT);
      expect(sends().map(([, , , text]) => text)).toEqual(['/brainstorming\n']);

      // Mark only inside draft (not above input box) is still refused.
      const ctx2 = vendorSetup(vendor, {
        commands: [{ label: 'brs', text: '/brainstorming' }],
      });
      ctx2.world.screen = (text) => (vendor === 'agy'
        ? agyScreen(text, 'Другой ответ без метки')
        : codexScreen(text, 'Другой ответ без метки'));
      ctx2.world.box = LINE;
      ctx2.answers.more();
      expect((await ctx2.pressNow(1)).outcome).toEqual({ result: 'refused', reason: 'на экране не видно этого ответа' });
      expect(ctx2.sends()).toEqual([]);
    });

    it('hold-on-option dictation triggers with existing manual text', async () => {
      const { world, hold, calls } = vendorSetup(vendor);
      world.box = 'Контекст: ';
      expect((await hold(1)).outcome).toEqual(SENT);
      expect(calls.filter(([n]) => n === 'keys')).toEqual([['keys', { mods: [17], key: 32 }, 10]]);
    });

    it('hasMark only inside draft is refused for option and enter', async () => {
      const { world, pressNow, sends } = vendorSetup(vendor);
      world.screen = (text) => (vendor === 'agy'
        ? agyScreen(text, 'Совсем другой ответ')
        : codexScreen(text, 'Совсем другой ответ'));
      world.box = LINE;
      expect((await pressNow(1)).outcome).toEqual({ result: 'refused', reason: 'на экране не видно этого ответа' });
      expect(sends()).toEqual([]);
    });

    it('no microtask gap between final refuseIfInactive and wezterm.send', async () => {
      const { winMan, wezterm, world, pressNow } = vendorSetup(vendor);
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
      expect((await pressNow(1)).outcome).toEqual(SENT);
      expect(gapAtSend).toBe(false);
    });

    it('pid change during fast-series Enter wait loop refuses before send', async () => {
      const { world, pressSeries, finish, sends, answers } = vendorSetup(vendor, {
        choices: choices('c1', [Q(1, 'ab')]),
      });
      let pasteCalls = 0;
      world.send = (text) => {
        pasteCalls += 1;
        if (pasteCalls === 1) return { ok: true };
        world.box = text === '\r' ? '' : world.box + text;
        return { ok: true };
      };
      world.on.sleep = () => {
        world.box = '1a ';
        world.windows[10].processId = 99;
      };
      answers.frame();
      world.time += 1000;
      const { versions } = await pressSeries([1, 1], 100);
      expect(await finish(versions)).toEqual([
        SENT,
        { result: 'refused', reason: 'процесс окна сменился' },
      ]);
      expect(sends().map(([, , , text]) => text)).toEqual(['1a ']);
    });
  });

  it('scrolled agy (top-only and bottom ↓ N more lines): option, command, standalone Enter pass; sendsEnter and bottom-hidden fast-series Enter refuse', async () => {
    // 1) Bottom-scrolled agy (↓ 3 more lines): option, non-submit amid command, standalone Enter pass.
    const ctx1 = vendorSetup('agy', {
      choices: choices('c1', [Q(1, 'ab')]),
      commands: [{ label: 'brs', text: '/brainstorming' }],
    });
    ctx1.world.raw = bottomScrolledAgyScreen(LINE);
    ctx1.answers.more();
    expect((await ctx1.pressNow(1)).outcome).toEqual(SENT); // amid non-submit command
    expect((await ctx1.pressNow(1)).outcome).toEqual(SENT); // option 1a
    expect((await ctx1.pressNow(1)).outcome).toEqual(SENT); // standalone Enter (> SERIES_MS)
    expect(ctx1.sends().map(([, , , text]) => text)).toEqual(['/brainstorming\n', '1a ', '\r']);

    // 2) Bottom-scrolled agy: fast-series Enter (awaited !== null) refuses 'в поле ввода не все ответы'.
    const ctx2 = vendorSetup('agy', { choices: choices('c1', [Q(1, 'ab')]) });
    ctx2.world.raw = bottomScrolledAgyScreen(LINE);
    ctx2.answers.frame();
    ctx2.world.time += 1000;
    const { versions } = await ctx2.pressSeries([1, 1], 100);
    expect(await ctx2.finish(versions)).toEqual([
      SENT,
      { result: 'refused', reason: 'в поле ввода не все ответы' },
    ]);
    expect(ctx2.sends().map(([, , , text]) => text)).toEqual(['1a ']);

    // 3) Scrolled agy (both top-only and bottom-scrolled): reply ('да') and hold-on-skill (amid submit) refuse 'поле ввода не пустое'.
    for (const raw of [scrolledAgyScreen(LINE), bottomScrolledAgyScreen(LINE)]) {
      const ctxReply = vendorSetup('agy', { choices: null, freeQuestion: true });
      ctxReply.world.raw = raw;
      expect((await ctxReply.pressNow(1)).outcome).toEqual({ result: 'refused', reason: 'поле ввода не пустое' });
      expect(ctxReply.sends()).toEqual([]);

      const ctxSubmit = vendorSetup('agy', { commands: [{ label: 'brs', text: '/brainstorming' }] });
      ctxSubmit.world.raw = raw;
      ctxSubmit.answers.more();
      expect((await ctxSubmit.hold(1)).outcome).toEqual({ result: 'refused', reason: 'поле ввода не пустое' });
      expect(ctxSubmit.sends()).toEqual([]);
    }

    // 4) Hold-on-option dictation on top-scrolled agy works when visible tail ends with '1a '.
    const ctxDict = vendorSetup('agy');
    ctxDict.world.raw = scrolledAgyScreen(LINE);
    ctxDict.world.send = (text) => {
      ctxDict.world.raw = scrolledAgyScreen(LINE).replace(
        '  в плашку или нет\n\u001b[38;5;23m─',
        `  в плашку или нет ${text}\n\u001b[38;5;23m─`,
      );
      return { ok: true };
    };
    expect((await ctxDict.hold(1)).outcome).toEqual(SENT);
    expect(ctxDict.calls.filter(([n]) => n === 'keys')).toEqual([['keys', { mods: [17], key: 32 }, 10]]);
  });

  it('collapsed codex ([Pasted Content N chars]): option, command, standalone Enter, dictation pass; sendsEnter refuses', async () => {
    // 1) option, amid non-submit command, standalone Enter pass.
    const ctx1 = vendorSetup('codex', {
      choices: choices('c1', [Q(1, 'ab')]),
      commands: [{ label: 'brs', text: '/brainstorming' }],
    });
    ctx1.world.raw = collapsedCodexScreen(LINE);
    ctx1.answers.more();
    expect((await ctx1.pressNow(1)).outcome).toEqual(SENT);
    expect((await ctx1.pressNow(1)).outcome).toEqual(SENT);
    expect((await ctx1.pressNow(1)).outcome).toEqual(SENT);
    expect(ctx1.sends().map(([, , , text]) => text)).toEqual(['/brainstorming\n', '1a ', '\r']);

    // 2) reply ('да') and hold-on-skill (amid submit) refuse 'поле ввода не пустое'.
    const ctxReply = vendorSetup('codex', { choices: null, freeQuestion: true });
    ctxReply.world.raw = collapsedCodexScreen(LINE);
    expect((await ctxReply.pressNow(1)).outcome).toEqual({ result: 'refused', reason: 'поле ввода не пустое' });
    expect(ctxReply.sends()).toEqual([]);

    const ctxSubmit = vendorSetup('codex', { commands: [{ label: 'brs', text: '/brainstorming' }] });
    ctxSubmit.world.raw = collapsedCodexScreen(LINE);
    ctxSubmit.answers.more();
    expect((await ctxSubmit.hold(1)).outcome).toEqual({ result: 'refused', reason: 'поле ввода не пустое' });
    expect(ctxSubmit.sends()).toEqual([]);

    // 3) Hold-on-option dictation on collapsed codex triggers when visible tail ends with '1a '.
    const ctxDict = vendorSetup('codex');
    ctxDict.world.raw = collapsedCodexScreen(LINE);
    ctxDict.world.send = (text) => {
      ctxDict.world.raw = collapsedCodexScreen(LINE).replace(
        '[Pasted Content 2110 chars]',
        `[Pasted Content 2110 chars] ${text}`,
      );
      return { ok: true };
    };
    expect((await ctxDict.hold(1)).outcome).toEqual(SENT);
    expect(ctxDict.calls.filter(([n]) => n === 'keys')).toEqual([['keys', { mods: [17], key: 32 }, 10]]);
  });
});
const DROPPED = { result: 'dropped' };
const THREE = [Q(1, 'ab'), Q(2, 'abc'), Q(3, 'ab')];
// Экран, на котором нет ни одной метки ответа.
const NO_MARK = screen('', 'Совсем другой придуманный ответ другой сессии');

describe('frame', () => {
  it('вопросы по очереди, затем Enter, затем пусто', async () => {
    const { answers, world, pressNow } = setup();
    expect(answers.count).toBe(7);
    const first = answers.frame();
    expect(first.keys.map(({ key }) => key)).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(labels(first)).toEqual(['1a', '1b', '', '', '']);
    await pressNow(2);
    expect(labels(answers.frame())).toEqual(['2a', '2b', '2c', '', '']);
    await pressNow(1);
    expect(labels(answers.frame())).toEqual(['Enter', '', '', '', '']);
    world.box = '1b 2a';
    await pressNow(1);
    expect(labels(answers.frame())).toEqual(BLANK);
  });

  it('из шести вариантов видны пять', () => {
    const { answers, world } = setup();
    world.sessions.demo.choices = choices('c6', [Q(12, 'abcdef')]);
    expect(labels(answers.frame())).toEqual(['12a', '12b', '12c', '12d', '12e']);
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
      expect(labels(answers.frame())).toEqual(visible ? ['1a', '1b', '', '', ''] : BLANK);
    },
  );

  it('ушли в другое окно и вернулись — тот же вопрос', async () => {
    const { answers, world, pressNow } = setup();
    await pressNow(1);
    world.active = 20;
    expect(labels(answers.frame())).toEqual(['1a', '1b', '', '', '']);
    world.active = 10;
    expect(labels(answers.frame())).toEqual(['2a', '2b', '2c', '', '']);
  });

  it('новый choices.id с теми же вопросами — снова первый', async () => {
    const { answers, world, pressNow } = setup();
    await pressNow(1);
    world.sessions.demo.choices = choices('c2');
    expect(labels(answers.frame())).toEqual(['1a', '1b', '', '', '']);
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
      const { accepted, outcome } = await pressNow(1);
      expect(accepted.status).toBe(200);
      expect(outcome).toEqual(SENT);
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

  it('сессию, у которой очередь не пуста, тоже считает активной: после отката шаг не потерян', async () => {
    const { answers, world, pressNow, pressSeries, finish } = setup();
    const show = (title) => {
      world.sessions[title] ??= session(`sess-${title}`, title);
      world.windows[10].title = title;
      return labels(answers.frame())[0];
    };
    expect((await pressNow(1)).outcome).toEqual(SENT);
    world.time += 1000;
    const { versions } = await pressSeries([1]);
    for (let i = 0; i < 99; i += 1) show(`s${i}`);
    // Память полна, и demo в ней старшая. Показ с непустой очередью это меняет.
    expect(show('demo')).toBe('Enter');
    show('one-more');
    expect(show('demo')).toBe('Enter');
    world.raw = NO_MARK;
    expect(await finish(versions)).toEqual([REFUSED]);
    expect(show('demo')).toBe('2a');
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
    expect(labels(answers.frame())).toEqual(['1a', '1b', '', '', '']);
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
    const { answers, calls, winMan, pressDone } = setup();
    const { version } = answers.frame();
    const { accepted, outcome, frame } = await pressDone(2, version);
    expect(accepted.status).toBe(200);
    expect(outcome).toEqual(SENT);
    expect(calls).toEqual([['list', 42], ['getText', 42, 0], ['send', 42, 0, '1b ', { paste: true }]]);
    expect(labels(accepted.body)).toEqual(['2a', '2b', '2c', '', '']);
    expect(labels(frame)).toEqual(['2a', '2b', '2c', '', '']);
    expect(accepted.body).toEqual({ ...frame, queued: true });
    expect(accepted.body).not.toHaveProperty('reason');
    expect(frame.version).not.toBe(version);
    expect(winMan.claudeWtWindowChoices.mock.calls).toContainEqual([{ id: 10, title: 'demo' }, { fresh: true }]);
  });

  it('Enter: \\r без вставки, потом все клавиши пустые', async () => {
    const { world, sends, pressNow } = setup();
    world.sessions.demo.choices = choices('c1', [Q(7, 'ab')]);
    const first = await pressNow(1);
    expect(first.outcome).toEqual(SENT);
    expect(labels(first.frame)).toEqual(['Enter', '', '', '', '']);
    world.box = '7a';
    const { accepted, outcome, frame } = await pressNow(1);
    expect(accepted.status).toBe(200);
    expect(outcome).toEqual(SENT);
    expect(sends().at(-1)).toEqual(['send', 42, 0, '\r', { paste: false }]);
    expect(labels(frame)).toEqual(BLANK);
  });

  it('review сменился на idle до нажатия — не отказ: спека разрешает оба', async () => {
    // Хук сам переводит review в idle через минуту, choices.id при этом прежний.
    const { answers, world, pressDone } = setup();
    const { version } = answers.frame();
    world.sessions.demo.state = 'idle';
    const { accepted, outcome } = await pressDone(1, version);
    expect(accepted.status).toBe(200);
    expect(outcome).toEqual(SENT);
  });

  it('между последней проверкой активного окна и send нет ни одной микрозадачи', async () => {
    const { winMan, wezterm, world, pressDone } = setup();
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
    const { accepted, outcome } = await pressDone(1);
    expect(accepted.status).toBe(200);
    expect(outcome).toEqual(SENT);
    expect(gapAtSend).toBe(false);
  });
});

describe('press: очередь', () => {
  it('следующий шаг отдан до начала печати', async () => {
    const { answers, calls, winMan } = setup();
    const { version } = answers.frame();
    const { status, body } = await answers.press(1, version);
    expect(status).toBe(200);
    expect(body.queued).toBe(true);
    expect(labels(body)).toEqual(['2a', '2b', '2c', '', '']);
    expect(calls).toEqual([]);
    expect(winMan.claudeWtWindowChoices.mock.calls.filter(([, opts]) => opts?.fresh)).toEqual([]);
  });

  it('серия печатается по порядку', async () => {
    const { answers, world, calls, sends, finish } = setup();
    world.send = (text) => {
      if (text !== '\r') world.box += text;
      return { ok: true };
    };
    const { version } = answers.frame();
    const one = await answers.press(1, version);
    expect(one.status).toBe(200);
    world.time += 100;
    const two = await answers.press(2, one.body.version);
    expect(two.status).toBe(200);
    expect(labels(two.body)).toEqual(['', 'Enter', '', '', '']);
    world.time += 500;
    const enter = await answers.press(2, two.body.version);
    expect(enter.status).toBe(200);
    expect(labels(enter.body)).toEqual(BLANK);
    expect(calls).toEqual([]);

    expect(await finish([version, one.body.version, two.body.version])).toEqual([SENT, SENT, SENT]);
    expect(sends().map(([, , , text]) => text)).toEqual(['1a ', '2b ', '\r']);
    // Следующее нажатие проверяется, только когда прежнее уже ушло.
    const each = ['list', 'getText', 'send'];
    expect(calls.map(([name]) => name)).toEqual([...each, ...each, ...each]);
    expect(answers.frame().version).toBe(enter.body.version);
  });

  it('опрос во время печати не возвращает старый шаг', async () => {
    const { answers, world, pressDone } = setup();
    const during = [];
    for (const name of ['list', 'getText', 'send']) {
      world.on[name] = () => { during.push(answers.frame()); };
    }
    const { accepted, outcome, frame } = await pressDone(1);
    expect(outcome).toEqual(SENT);
    expect(during).toHaveLength(3);
    for (const shown of [...during, frame]) {
      expect(labels(shown)).toEqual(['2a', '2b', '2c', '', '']);
      expect(shown.version).toBe(accepted.body.version);
    }
  });

  it('нажатие, пришедшее во время печати, принимается и печатается следом', async () => {
    const { answers, world, sends, pressDone, outcomeOf } = setup();
    let second;
    world.on.getText = async () => {
      if (second) return;
      world.time += 100;
      const { version } = answers.frame();
      second = { version, ...await answers.press(3, version) };
    };
    const { outcome } = await pressDone(1);
    expect(outcome).toEqual(SENT);
    expect(second.status).toBe(200);
    expect(labels(second.body)).toEqual(['', '', 'Enter', '', '']);
    expect(await outcomeOf(second.version)).toEqual(SENT);
    expect(sends().map(([, , , text]) => text)).toEqual(['1a ', '2c ']);
  });

  it.each([1, 2, 3])('отказ %i-го нажатия: следующие не печатаются, доска возвращается', async (bad) => {
    const { answers, world, sends, pressSeries, finish, pressDone } = setup();
    world.sessions.demo.choices = choices('c1', THREE);
    let reads = 0;
    world.on.getText = () => {
      reads += 1;
      if (reads === bad) world.raw = NO_MARK;
    };
    const { versions, body } = await pressSeries([1, 1, 1]);
    expect(labels(body)).toEqual(['Enter', '', '', '', '']);
    expect(await finish(versions)).toEqual([1, 2, 3].map((n) => {
      if (n < bad) return SENT;
      return n === bad ? REFUSED : DROPPED;
    }));
    const before = ['1a ', '2a ', '3a '].slice(0, bad - 1);
    expect(sends().map(([, , , text]) => text)).toEqual(before);

    const frame = answers.frame();
    expect(labels(frame)[0]).toBe(`${bad}a`);
    expect([...versions, body.version]).not.toContain(frame.version);

    // Очередь не зависла: после паузы сорвавшийся вопрос можно ответить снова.
    world.raw = undefined;
    world.time += 1000;
    expect((await pressDone(1, frame.version)).outcome).toEqual(SENT);
    expect(sends().at(-1)[3]).toBe(`${bad}a `);
  });

  it.each([
    ['сменилось окно', (world) => { world.active = 20; }, (world) => { world.active = 10; }, '2a'],
    ['пришёл новый ответ', (world) => { world.sessions.demo.choices = choices('c2', THREE); }, () => {}, '1a'],
    ['агент стал active', (world) => { world.sessions.demo.state = 'active'; },
      (world) => { world.sessions.demo.state = 'review'; }, '2a'],
  ])('посреди очереди %s — печать останавливается', async (_name, change, restore, label) => {
    const { answers, world, sends, pressSeries, finish } = setup();
    world.sessions.demo.choices = choices('c1', THREE);
    const { versions } = await pressSeries([1, 1, 1]);
    world.on.send = () => change(world);
    expect(await finish(versions)).toEqual([SENT, REFUSED, DROPPED]);
    expect(sends().map(([, , , text]) => text)).toEqual(['1a ']);
    restore(world);
    expect(labels(answers.frame())[0]).toBe(label);
  });

  it('пока очередь не пуста, нажатие в другом окне получает 409 без причины', async () => {
    const { answers, world, sends, flush, settle, outcomeOf, pressDone } = setup();
    const { version } = answers.frame();
    expect((await answers.press(1, version)).status).toBe(200);
    world.active = 20;
    world.time += 1000;
    const other = answers.frame();
    expect(labels(other)).toEqual(['1a', '1b', '', '', '']);
    const { status, body } = await answers.press(1, other.version);
    expect(status).toBe(409);
    expect(body).toEqual(other);
    expect(body).not.toHaveProperty('reason');
    expect(sends()).toEqual([]);

    // Нажатие из очереди в чужое окно не ушло, отброшенное тоже не напечаталось.
    flush();
    expect(await outcomeOf(version)).toEqual(REFUSED);
    await settle();
    expect(sends()).toEqual([]);

    // Очередь пуста — в другом окне снова можно отвечать.
    world.panes = [{ pane_id: 0, title: 'other' }];
    world.time += 1000;
    expect((await pressDone(1)).outcome).toEqual(SENT);
    expect(sends()).toEqual([['send', 43, 0, '1a ', { paste: true }]]);
  });

  it.each([
    ['другая сессия в том же окне', (world) => { world.sessions.demo.sessionId = 'sess-new'; }],
    ['новый ответ той же сессии', (world) => { world.sessions.demo.choices = choices('c2'); }],
    ['та же сессия в другом окне', (world) => {
      world.windows[20].title = 'demo';
      world.active = 20;
    }],
  ])('очередь не пуста, %s: кнопки обычные, нажатие получает 409', async (_name, change) => {
    const { answers, world, sends, settle, outcomeOf } = setup();
    const { version } = answers.frame();
    expect((await answers.press(1, version)).status).toBe(200);
    change(world);
    world.time += 1000;
    const next = answers.frame();
    expect(labels(next)).toEqual(['1a', '1b', '', '', '']);
    const { status, body } = await answers.press(1, next.version);
    expect(status).toBe(409);
    expect(body).not.toHaveProperty('reason');
    await settle();
    expect(await outcomeOf(version)).toEqual(REFUSED);
    expect(sends()).toEqual([]);
  });

  it.each([
    ['ушёл ровно в срок', 3000, SENT, 1],
    ['опоздал на 1 мс', 3001, { result: 'refused', reason: 'нажатие ждало слишком долго' }, 0],
  ])('срок 3 с: %s', async (_name, ms, expected, count) => {
    const { answers, world, sends, pressDone } = setup();
    const { version } = answers.frame();
    world.on.getText = () => { world.time += ms; };
    const { accepted, outcome } = await pressDone(1, version);
    expect(accepted.status).toBe(200);
    expect(outcome).toEqual(expected);
    expect(sends()).toHaveLength(count);
  });

  it.each([
    ['ушло ровно в срок', 3000, SENT, ['1a ', '2a ']],
    ['опоздало на 1 мс', 3001, { result: 'refused', reason: 'нажатие ждало слишком долго' }, ['1a ']],
  ])('срок 3 с, время ушло на первое нажатие: второе %s', async (_name, ms, expected, texts) => {
    const { world, sends, pressSeries, finish } = setup();
    const { versions } = await pressSeries([1, 1]);
    const acceptedAt = world.time;
    // Сама отправка первого долгая: его срок к этому времени уже проверен.
    world.on.send = () => { world.time = acceptedAt + ms; };
    expect(await finish(versions)).toEqual([SENT, expected]);
    expect(sends().map(([, , , text]) => text)).toEqual(texts);
  });

  it.each([
    ['текст виден в поле — следующее печатается', '1a 2a', [SENT, SENT, SENT], ['1a ', '2a ', '3a '], 'Enter'],
    ['текста не видно — следующее не печатается', '1a', [SENT, UNCLEAR, DROPPED], ['1a ', '2a '], '2a'],
  ])('неясная отправка посреди очереди: %s', async (_name, box, outcomes, texts, label) => {
    const { answers, world, sends, pressSeries, finish } = setup();
    world.sessions.demo.choices = choices('c1', THREE);
    world.send = (text) => {
      if (text !== '2a ') return { ok: true };
      world.box = box;
      return { ok: false, unknown: true, reason: 'send-text: таймаут' };
    };
    const { versions } = await pressSeries([1, 1, 1]);
    expect(await finish(versions)).toEqual(outcomes);
    expect(sends().map(([, , , text]) => text)).toEqual(texts);
    expect(labels(answers.frame())[0]).toBe(label);
  });
});

describe('press: кадр отстал от подтверждённого шага', () => {
  // Окна 10 и 20 показывают одну сессию. Кадр окна 20 построен, пока нажатие из
  // окна 10 ещё отправлялось, а после `sent` кадр никто не перестраивал. Поэтому
  // здесь не `pressDone`: он в конце зовёт `frame` и обновил бы отставший кадр.
  const staleFrame = async ({ answers, world, flush, outcomeOf }) => {
    world.time += 1000;
    const { version } = answers.frame();
    world.windows[20].title = 'demo';
    let stale;
    world.on.send = () => {
      world.active = 20;
      stale = answers.frame();
    };
    expect((await answers.press(1, version)).status).toBe(200);
    flush();
    expect(await outcomeOf(version)).toEqual(SENT);
    world.on = {};
    world.time += 1000;
    return stale;
  };

  it.each([
    ['ответ', () => {}, '1a', '1a ', '2a'],
    ['Enter', async ({ world, pressNow }) => {
      world.sessions.demo.choices = choices('c1', [Q(1, 'ab')]);
      expect((await pressNow(1)).outcome).toEqual(SENT);
      world.box = '1a';
    }, 'Enter', '\r', ''],
  ])('%s из одного окна не уходит второй раз в другое', async (_name, prepare, shown, text, next) => {
    const ctx = setup();
    const { answers, sends, settle } = ctx;
    await prepare(ctx);
    const before = sends().length;
    const stale = await staleFrame(ctx);
    expect(labels(stale)[0]).toBe(shown);

    const { status, body } = await answers.press(1, stale.version);
    expect(status).toBe(409);
    expect(body).not.toHaveProperty('reason');
    expect(body).not.toHaveProperty('queued');
    expect(labels(body)[0]).toBe(next);
    expect(body.version).not.toBe(stale.version);
    expect(body).toEqual(answers.frame());
    await settle();
    expect(sends().slice(before)).toEqual([['send', 42, 0, text, { paste: text !== '\r' }]]);
  });

  it('по новому кадру другого окна отвечать можно', async () => {
    const ctx = setup();
    const { version } = await staleFrame(ctx);
    const { status, body } = await ctx.answers.press(1, version);
    expect(status).toBe(409);
    ctx.world.time += 100;
    expect((await ctx.pressDone(1, body.version)).outcome).toEqual(SENT);
    // Весь список: второй раз тот же ответ в другое окно не ушёл.
    expect(ctx.sends()).toEqual([
      ['send', 42, 0, '1a ', { paste: true }],
      ['send', 43, 0, '2a ', { paste: true }],
    ]);
  });

  it('отказ показал Enter — двойное нажатие его не нажмёт: 99 мс — 409, 100 мс — 200', async () => {
    const ctx = setup();
    const { answers, world, sends, settle, pressDone } = ctx;
    world.sessions.demo.choices = choices('c1', [Q(1, 'ab')]);
    const stale = await staleFrame(ctx);
    world.box = '1a';
    const { status, body } = await answers.press(1, stale.version);
    expect(status).toBe(409);
    expect(labels(body)[0]).toBe('Enter');
    world.time += 99;
    expect((await answers.press(1, body.version)).status).toBe(409);
    await settle();
    expect(sends()).toEqual([['send', 42, 0, '1a ', { paste: true }]]);
    world.time += 1;
    const { accepted, outcome } = await pressDone(1, body.version);
    expect(accepted.status).toBe(200);
    expect(outcome).toEqual(SENT);
    expect(sends().at(-1)).toEqual(['send', 43, 0, '\r', { paste: false }]);
  });

  it('очередь не пуста, кадр остался на шаге принятого нажатия — 409', async () => {
    const { answers, world, randomId, sends, settle, outcomeOf } = setup();
    const { version } = answers.frame();
    // Новый кадр не построился, в памяти остался прежний, уже с новой версией.
    randomId.mockImplementationOnce(() => 'v-accepted').mockImplementationOnce(() => { throw new Error('сбой кадра'); });
    await expect(answers.press(1, version)).rejects.toThrow('сбой кадра');
    world.time += 1000;
    const { status, body } = await answers.press(2, 'v-accepted');
    expect(status).toBe(409);
    expect(labels(body)).toEqual(['2a', '2b', '2c', '', '']);
    await settle();
    expect(await outcomeOf(version)).toEqual(SENT);
    expect(sends()).toEqual([['send', 42, 0, '1a ', { paste: true }]]);
  });

  it('очередь не пуста, у другой сессии подходящий по номеру шаг — всё равно 409', async () => {
    const { answers, world, sends, pressNow, settle, outcomeOf } = setup();
    world.active = 20;
    world.panes = [{ pane_id: 0, title: 'other' }];
    expect((await pressNow(1)).outcome).toEqual(SENT);
    world.active = 10;
    world.panes = undefined;
    world.time += 1000;
    const { version } = answers.frame();
    expect((await answers.press(1, version)).status).toBe(200);
    world.active = 20;
    world.time += 1000;
    const other = answers.frame();
    // Второй вопрос — тот же номер шага, что ждёт очередь окна 10.
    expect(labels(other)).toEqual(['2a', '2b', '2c', '', '']);
    const { status, body } = await answers.press(1, other.version);
    expect(status).toBe(409);
    expect(body).toEqual(other);
    await settle();
    expect(await outcomeOf(version)).toEqual(REFUSED);
    expect(sends()).toEqual([['send', 43, 0, '1a ', { paste: true }]]);
  });

  it.each([
    ['сессия забыта', ({ answers, world }) => {
      for (let i = 0; i < 100; i += 1) {
        world.sessions[`s${i}`] = session(`sess-s${i}`, `s${i}`);
        world.windows[10].title = `s${i}`;
        expect(() => answers.frame()).toThrow('сбой кадра');
      }
      world.windows[10].title = 'demo';
    }],
    ['помнится другой ответ', ({ answers, world }) => {
      world.sessions.demo.choices = choices('c2');
      expect(() => answers.frame()).toThrow('сбой кадра');
      world.sessions.demo.choices = choices('c1');
    }],
  ])('%s — 409, ничего не напечатано', async (_name, change) => {
    const ctx = setup();
    const { answers, randomId, calls, settle } = ctx;
    const { version } = answers.frame();
    // Кадр не построился: память уже другая, а отданный кадр прежний.
    const good = randomId.getMockImplementation();
    randomId.mockImplementation(() => { throw new Error('сбой кадра'); });
    change(ctx);
    randomId.mockImplementation(good);
    const { status, body } = await answers.press(1, version);
    expect(status).toBe(409);
    expect(body).not.toHaveProperty('reason');
    expect(body).toEqual(answers.frame());
    await settle();
    expect(calls).toEqual([]);
  });
});

describe('result', () => {
  it('неизвестная версия, undefined и отброшенное нажатие — 404', async () => {
    const { answers, pressDone } = setup();
    const unknown = { status: 404, body: { error: 'Unknown press' } };
    const { accepted } = await pressDone(1);
    expect((await answers.press(1, accepted.body.version)).status).toBe(409);
    for (const version of ['nope', undefined, accepted.body.version]) {
      expect(await answers.result(version)).toEqual(unknown);
    }
  });

  it('ждёт конца печати, а после неё отвечает то же самое', async () => {
    const { answers, world, flush } = setup();
    const { version } = answers.frame();
    let sent = false;
    world.on.send = () => { sent = true; };
    await answers.press(1, version);
    const early = answers.result(version).then((result) => ({ sent, result }));
    flush();
    expect(await early).toEqual({ sent: true, result: { status: 200, body: SENT } });
    expect(await answers.result(version)).toEqual({ status: 200, body: SENT });
  });
});

describe('press: 409 без причины, wezterm не вызван', () => {
  const refusedQuietly = async ({ status, body }, { calls, settle }) => {
    expect(status).toBe(409);
    expect(body).not.toHaveProperty('reason');
    expect(body).not.toHaveProperty('queued');
    expect(body.keys).toHaveLength(7);
    // Печать отложена, поэтому «не вызван» проверяется после её запуска.
    await settle();
    expect(calls).toEqual([]);
  };

  it.each([['чужая', 'nope'], ['пустая', ''], ['отсутствующая', undefined]])('%s версия', async (_name, version) => {
    const ctx = setup();
    ctx.answers.frame();
    await refusedQuietly(await ctx.answers.press(1, version), ctx);
  });

  it('до первого опроса версии ещё нет', async () => {
    const ctx = setup();
    await refusedQuietly(await ctx.answers.press(1, undefined), ctx);
    await refusedQuietly(await ctx.answers.press(1, null), ctx);
  });

  it('старая версия, даже если вид вернулся к прежнему', async () => {
    const ctx = setup();
    const { answers, world } = ctx;
    const { version } = answers.frame();
    world.active = 20;
    answers.frame();
    world.active = 10;
    answers.frame();
    await refusedQuietly(await answers.press(1, version), ctx);
  });

  it.each([3, 4, 5, 0, 8, 1.5, '1', undefined])('пустая или несуществующая клавиша %s', async (key) => {
    const ctx = setup();
    const { version } = ctx.answers.frame();
    await refusedQuietly(await ctx.answers.press(key, version), ctx);
    // Нажатие не принято в работу, поэтому версия прежняя.
    expect(ctx.answers.frame().version).toBe(version);
  });

  it('дребезг после последнего ответа не нажимает Enter', async () => {
    const { answers, world, sends, settle } = setup();
    world.sessions.demo.choices = choices('c1', [Q(1, 'ab')]);
    const { body } = await answers.press(1, answers.frame().version);
    world.box = '1a';
    expect(labels(body)[0]).toBe('Enter');
    // И пока ответ ещё в очереди, и когда он уже напечатан.
    expect((await answers.press(1, body.version)).status).toBe(409);
    await settle();
    expect((await answers.press(1, body.version)).status).toBe(409);
    await settle();
    expect(sends()).toEqual([['send', 42, 0, '1a ', { paste: true }]]);
  });

  it('два одновременных нажатия с одной версией — один send', async () => {
    const { answers, sends, settle } = setup();
    const { version } = answers.frame();
    const results = await Promise.all([answers.press(1, version), answers.press(2, version)]);
    expect(results.map(({ status }) => status)).toEqual([200, 409]);
    expect(results[1].body).not.toHaveProperty('reason');
    await settle();
    expect(sends()).toEqual([['send', 42, 0, '1a ', { paste: true }]]);
  });

  it('одна версия не срабатывает дважды', async () => {
    const { answers, world, sends, settle, outcomeOf } = setup();
    const { version } = answers.frame();
    expect((await answers.press(1, version)).status).toBe(200);
    world.time += 1000;
    expect((await answers.press(1, version)).status).toBe(409);
    await settle();
    world.time += 1000;
    expect((await answers.press(1, version)).status).toBe(409);
    await settle();
    expect(await outcomeOf(version)).toEqual(SENT);
    expect(sends()).toEqual([['send', 42, 0, '1a ', { paste: true }]]);
  });

  it('версия сменена синхронно, ещё до первого await', () => {
    const { answers } = setup();
    const { version } = answers.frame();
    answers.press(1, version);
    expect(answers.frame().version).not.toBe(version);
  });
});

describe('press: проверка не прошла — отказ с причиной, шаг прежний', () => {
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
    'на экране нет ни одной метки': ({ world }) => { world.raw = NO_MARK; },
    'окно сменилось, пока работал list': ({ world }) => { world.on.list = () => { world.active = 20; }; },
    'окно сменилось, пока читался экран': ({ world }) => { world.on.getText = () => { world.active = 20; }; },
  };

  it.each(Object.entries(cases))('%s', async (_name, change) => {
    const ctx = setup();
    const { answers, world, sends, logs, pressDone } = ctx;
    const { version } = answers.frame();
    change(ctx);
    const { accepted, outcome, frame: after } = await pressDone(1, version);
    expect(accepted.status).toBe(200);
    expect(outcome).toEqual(REFUSED);
    expect(accepted.body.version).not.toBe(version);
    expect([version, accepted.body.version]).not.toContain(after.version);
    for (const { keys } of [accepted.body, after]) expect(keys).toHaveLength(7);
    expect(JSON.stringify([accepted.body, outcome, after])).not.toContain('sess-');
    expect(sends()).toEqual([]);
    expect(logs.some((l) => l.includes('sess-demo') && l.includes(outcome.reason))).toBe(true);

    // Вернули всё как было: шаг прежний, после паузы можно нажать снова.
    const clean = setup().world;
    Object.assign(world, { ...clean, time: world.time, listFails: undefined, textFails: undefined, on: {} });
    ctx.winMan.claudeWtWindowChoices.mockImplementation(({ title }) => world.sessions[title] ?? null);
    const frame = answers.frame();
    expect(labels(frame)).toEqual(['1a', '1b', '', '', '']);
    world.time += 1000;
    const again = await pressDone(1, frame.version);
    expect(again.accepted.status).toBe(200);
    expect(again.outcome).toEqual(SENT);
    expect(sends()).toHaveLength(1);
  });

  it('окно сменилось ещё до проверок — wezterm не вызван вовсе', async () => {
    const { answers, world, calls, flush, outcomeOf } = setup();
    const { version } = answers.frame();
    world.active = 20;
    const { status, body } = await answers.press(1, version);
    expect(status).toBe(200);
    // В теле — кнопки того окна, которое активно сейчас.
    expect(body.version).toBe(answers.frame().version);
    flush();
    expect(await outcomeOf(version)).toEqual(REFUSED);
    expect(calls).toEqual([]);
    // После отката версия новая, хотя вид этого окна не менялся.
    const after = answers.frame();
    expect(after.keys).toEqual(body.keys);
    expect(after.version).not.toBe(body.version);
  });

  it('откат будит долгий опрос (onChange): версия новая без смены окна', async () => {
    const { answers, world, flush, outcomeOf, onChange } = setup();
    const { version } = answers.frame();
    world.active = 20;
    await answers.press(1, version);
    expect(onChange).not.toHaveBeenCalled();
    flush();
    expect(await outcomeOf(version)).toEqual(REFUSED);
    expect(onChange).toHaveBeenCalledOnce();
  });

  it('Enter с пустым полем не отправляется, шаг остаётся Enter', async () => {
    const { world, sends, pressNow } = setup();
    world.sessions.demo.choices = choices('c1', [Q(1, 'ab')]);
    expect((await pressNow(1)).outcome).toEqual(SENT);
    world.box = '';
    const { accepted, outcome, frame } = await pressNow(1);
    expect(accepted.status).toBe(200);
    expect(outcome).toEqual(REFUSED);
    expect(labels(frame)).toEqual(['Enter', '', '', '', '']);
    expect(sends()).toHaveLength(1);
  });

  it('send вернул unknown: false — текст не ушёл, экран не перечитывается', async () => {
    const { world, calls, logs, pressDone } = setup();
    world.send = () => ({ ok: false, unknown: false, reason: 'нет сокета' });
    const { accepted, outcome, frame } = await pressDone(1);
    expect(accepted.status).toBe(200);
    expect(outcome).toEqual(REFUSED);
    expect(logs.some((l) => l.includes('нет сокета'))).toBe(true);
    expect(labels(frame)).toEqual(['1a', '1b', '', '', '']);
    expect(calls.map(([name]) => name)).toEqual(['list', 'getText', 'send']);
  });
});

describe('press: неясно, ушёл ли текст', () => {
  const unknown = () => ({ ok: false, unknown: true, reason: 'send-text: таймаут' });

  it('ответ виден в конце поля — следующий шаг, второго send нет', async () => {
    const { answers, world, calls, sends, settle, pressDone } = setup();
    world.sessions.demo.choices = choices('c1', [Q(1, 'ab'), Q(12, 'ab')]);
    world.send = () => {
      world.box = 'набрано раньше 1\n  a';
      return unknown();
    };
    const { accepted, outcome, frame } = await pressDone(1);
    expect(accepted.status).toBe(200);
    expect(outcome).toEqual(SENT);
    expect(labels(frame)[0]).toBe('12a');
    expect(calls.map(([name]) => name)).toEqual(['list', 'getText', 'send', 'getText']);

    // Шаг сменился, значит и здесь 100 мс нажатия не принимаются.
    world.send = () => ({ ok: true });
    world.time += 99;
    expect((await answers.press(1, frame.version)).status).toBe(409);
    await settle();
    expect(sends()).toHaveLength(1);
    world.time += 1;
    const next = await pressDone(1, frame.version);
    expect(next.accepted.status).toBe(200);
    expect(next.outcome).toEqual(SENT);
  });

  it('Enter: поле стало пустым — готово', async () => {
    const { world, sends, pressNow } = setup();
    world.sessions.demo.choices = choices('c1', [Q(1, 'ab')]);
    expect((await pressNow(1)).outcome).toEqual(SENT);
    world.box = '1a';
    world.send = () => {
      world.box = '';
      return unknown();
    };
    const { accepted, outcome, frame } = await pressNow(1);
    expect(accepted.status).toBe(200);
    expect(outcome).toEqual(SENT);
    expect(labels(frame)).toEqual(BLANK);
    expect(sends()).toHaveLength(2);
  });

  it.each([
    ['в поле другое', (world) => { world.box = '1b'; }],
    ['поле пустое', (world) => { world.box = ''; }],
    ['вместо поля диалог', (world) => { world.box = null; }],
    ['экран не прочитан', (world) => { world.textFails = { ok: false, reason: 'get-text: таймаут' }; }],
    ['чтение бросило исключение', (world) => { world.on.getText = () => { throw new Error('сбой'); }; }],
  ])('ответ: %s — неясно, шаг прежний, один send и одно чтение', async (_name, after) => {
    const { world, calls, pressDone } = setup();
    world.send = () => {
      after(world);
      return unknown();
    };
    const { accepted, outcome, frame } = await pressDone(1);
    expect(accepted.status).toBe(200);
    expect(outcome).toEqual(UNCLEAR);
    expect(labels(frame)).toEqual(['1a', '1b', '', '', '']);
    expect(calls.map(([name]) => name)).toEqual(['list', 'getText', 'send', 'getText']);
  });

  it.each([['текст остался', '1a'], ['вместо поля диалог', null]])('Enter: %s — неясно, шаг прежний', async (_name, box) => {
    const { world, pressNow, sends } = setup();
    world.sessions.demo.choices = choices('c1', [Q(1, 'ab')]);
    expect((await pressNow(1)).outcome).toEqual(SENT);
    world.box = '1a';
    world.send = () => {
      world.box = box;
      return unknown();
    };
    const { accepted, outcome, frame } = await pressNow(1);
    expect(accepted.status).toBe(200);
    expect(outcome).toEqual(UNCLEAR);
    expect(labels(frame)).toEqual(['Enter', '', '', '', '']);
    expect(sends()).toHaveLength(2);
  });

  it('send бросил исключение — тоже неясно: одно чтение, без повтора', async () => {
    const { world, calls, pressDone } = setup();
    world.send = () => { throw new Error('сбой send sess-demo'); };
    const { accepted, outcome } = await pressDone(1);
    expect(accepted.status).toBe(200);
    expect(outcome).toEqual(UNCLEAR);
    expect(JSON.stringify([accepted.body, outcome])).not.toContain('sess-');
    expect(calls.map(([name]) => name)).toEqual(['list', 'getText', 'send', 'getText']);
  });

  it('send бросил исключение синхронно — тоже неясно, а не отказ', async () => {
    const { wezterm, calls, pressDone } = setup();
    wezterm.send.mockImplementation(() => { throw new Error('сбой'); });
    expect((await pressDone(1)).outcome).toEqual(UNCLEAR);
    expect(wezterm.send).toHaveBeenCalledOnce();
    expect(calls.map(([name]) => name)).toEqual(['list', 'getText', 'getText']);
  });

  it('исключение после отправки — неясно, а не отказ; дальше очередь не печатает, но живёт', async () => {
    const { answers, world, log, logs, sends, pressSeries, finish, pressDone } = setup();
    world.sessions.demo.choices = choices('c1', THREE);
    const write = log.getMockImplementation();
    log.mockImplementation((msg, level) => {
      if (msg.includes(': отправлено')) throw new Error('журнал сломался');
      write(msg, level);
    });
    const { versions } = await pressSeries([1, 1]);
    const outcomes = await finish(versions);
    expect(outcomes).toEqual([UNCLEAR, DROPPED]);
    expect(JSON.stringify(outcomes)).not.toContain('журнал');
    expect(sends()).toHaveLength(1);
    // Причина отката видна в логе.
    expect(logs.at(-1)).toMatch(/^error: .*журнал сломался/);

    log.mockImplementation(write);
    world.time += 1000;
    expect((await pressDone(1, answers.frame().version)).outcome).toEqual(SENT);
  });
});

describe('press: внешний текст в http не уходит', () => {
  // Заголовок панели (`claude --resume <id>`) и stderr wezterm могут нести id
  // сессии и пути: в ответе им не место, в логе они нужны.
  const LEAK = 'claude --resume 00000000-1111-2222-3333-444444444444';
  const fail = { ok: false, reason: LEAK };

  it.each([
    ['заголовок панели', (world) => { world.panes = [{ pane_id: 0, title: LEAK }]; }, REFUSED],
    ['list', (world) => { world.listFails = fail; }, REFUSED],
    ['getText', (world) => { world.textFails = fail; }, REFUSED],
    ['send, текст не ушёл', (world) => { world.send = () => ({ ...fail, unknown: false }); }, REFUSED],
    ['send, неясно', (world) => { world.send = () => ({ ...fail, unknown: true }); }, UNCLEAR],
  ])('%s', async (_name, change, expected) => {
    const { answers, world, logs, pressDone } = setup();
    const { version } = answers.frame();
    change(world);
    const { accepted, outcome } = await pressDone(1, version);
    expect(accepted.status).toBe(200);
    expect(outcome).toEqual(expected);
    expect(JSON.stringify([accepted.body, outcome])).not.toContain('00000000');
    expect(logs.some((l) => l.includes(LEAK))).toBe(true);
  });
});

describe('press: паузы', () => {
  const ok = () => ({ ok: true });
  /**
   * За 1 мс до конца паузы нажатие отбрасывается насовсем, в конце — принимается.
   * `ms` 0 — паузы уже нет, нажатие принимается сразу.
   */
  const expectPause = async ({ answers, world, calls, sends, settle, pressDone }, version, ms) => {
    const before = sends().length;
    if (ms > 0) {
      const callsBefore = calls.length;
      world.time += ms - 1;
      const early = await answers.press(1, version);
      expect(early.status).toBe(409);
      expect(early.body).not.toHaveProperty('reason');
      expect(early.body.keys).toHaveLength(7);
      world.time += 1;
      await settle();
      // Не только `send`: отброшенное нажатие не вызывает wezterm вовсе.
      expect(calls).toHaveLength(callsBefore);
    }
    const { accepted, outcome } = await pressDone(1, version);
    expect(accepted.status).toBe(200);
    expect(outcome).toEqual(SENT);
    expect(sends()).toHaveLength(before + 1);
  };

  it.each([
    ['вопрос', 100, 'sent', '2a ', () => {}],
    ['Enter', 100, 'sent', '\r', (world) => { world.sessions.demo.choices = choices('c1', [Q(1, 'ab')]); }],
    ['шаг после refused', 1000, 'refused', '1a ', (world) => { world.raw = NO_MARK; }],
    ['шаг после unclear', 1000, 'unclear', '1a ', (world) => {
      world.send = () => ({ ok: false, unknown: true, reason: 'таймаут' });
    }],
  ])('на границе, показан %s: %i мс', async (_name, ms, result, text, prepare) => {
    const ctx = setup();
    prepare(ctx.world);
    const { outcome, frame } = await ctx.pressDone(1);
    expect(outcome.result).toBe(result);
    // Enter нажимается раньше `SERIES_MS` после ответа и ждёт его в поле.
    Object.assign(ctx.world, { raw: undefined, send: ok, box: text === '\r' ? '1a' : 'набрано' });
    await expectPause(ctx, frame.version, ms);
    expect(ctx.sends().at(-1)).toEqual(['send', 42, 0, text, { paste: text !== '\r' }]);
  });

  it('конца печати не ждут: 99 мс и 100 мс, пока первое ещё в очереди', async () => {
    const { answers, world, sends, finish } = setup();
    const { version } = answers.frame();
    const { body } = await answers.press(1, version);
    world.time += 99;
    expect((await answers.press(1, body.version)).status).toBe(409);
    world.time += 1;
    expect((await answers.press(2, body.version)).status).toBe(200);
    expect(await finish([version, body.version])).toEqual([SENT, SENT]);
    expect(sends().map(([, , , text]) => text)).toEqual(['1a ', '2b ']);
  });

  // Кадр читает V:, и диск может подвиснуть. Человек видит новый шаг только
  // после ответа, поэтому пауза раньше начинаться не может.
  const slowFrame = (ctx) => {
    const read = ctx.winMan.claudeWtWindowChoices.getMockImplementation();
    ctx.winMan.claudeWtWindowChoices.mockImplementation((win, opts) => {
      if (!opts?.fresh) ctx.world.time += 600;
      return read(win, opts);
    });
    return () => ctx.winMan.claudeWtWindowChoices.mockImplementation(read);
  };

  it.each([
    // Enter нажимается раньше `SERIES_MS` после ответа и ждёт его в поле.
    ['после шага Enter сразу не нажать', ok, SENT, 100, '1a'],
    ['после неясной отправки ответ сразу не повторить',
      () => ({ ok: false, unknown: true, reason: 'таймаут' }), UNCLEAR, 1000, 'набрано'],
  ])('считаются от готового кадра: %s', async (_name, send, expected, ms, box) => {
    const ctx = setup();
    const { answers, world, sends, flush, settle, outcomeOf } = ctx;
    world.sessions.demo.choices = choices('c1', [Q(1, 'ab')]);
    const { version } = answers.frame();
    world.send = send;
    const restore = slowFrame(ctx);
    expect((await answers.press(1, version)).status).toBe(200);
    flush();
    expect(await outcomeOf(version)).toEqual(expected);
    restore();

    world.send = ok;
    world.box = box;
    const shown = answers.frame().version;
    expect((await answers.press(1, shown)).status).toBe(409);
    await settle();
    expect(sends()).toHaveLength(1);
    await expectPause(ctx, shown, ms);
  });

  it('409 по устаревшей версии после смены окна показал Enter — 100 мс', async () => {
    const ctx = setup();
    const { answers, world, pressNow } = ctx;
    world.sessions.demo.choices = choices('c1', [Q(1, 'ab')]);
    expect((await pressNow(1)).outcome).toEqual(SENT);
    world.box = '1a';
    world.time += 1000;
    world.active = 20;
    const old = answers.frame();
    world.active = 10;
    answers.frame();
    const { status, body } = await answers.press(1, old.version);
    expect(status).toBe(409);
    expect(labels(body)[0]).toBe('Enter');
    await expectPause(ctx, body.version, 100);
  });

  it.each([
    ['вопрос', 100, () => {}, ['1a', '1b', '', '', '']],
    ['пустые клавиши', 100, ({ winMan }) => {
      winMan.claudeWtWindowChoices.mockImplementationOnce(() => null);
    }, BLANK],
    ['чтение сорвалось', 1000, ({ winMan }) => {
      winMan.claudeWtWindowChoices.mockImplementationOnce(() => { throw new Error('сбой чтения'); });
    }, BLANK],
  ])('409 с новой версией, %s: %i мс', async (_name, ms, change, shown) => {
    const ctx = setup();
    change(ctx);
    const { status, body } = await ctx.answers.press(1, 'старая');
    expect(status).toBe(409);
    expect(labels(body)).toEqual(shown);
    await expectPause(ctx, ctx.answers.frame().version, ms);
  });

  it('frame бросил исключение при 409 — самая долгая пауза', async () => {
    const ctx = setup();
    ctx.randomId.mockImplementationOnce(() => { throw new Error('сбой кадра'); });
    await expect(ctx.answers.press(1, 'старая')).rejects.toThrow('сбой кадра');
    await expectPause(ctx, ctx.answers.frame().version, 1000);
  });

  it('пауза после 409 считается от готового кадра', async () => {
    const ctx = setup();
    const restore = slowFrame(ctx);
    const { status, body } = await ctx.answers.press(1, 'старая');
    restore();
    expect(status).toBe(409);
    await expectPause(ctx, body.version, 100);
  });

  it('раннее нажатие по текущей версии паузу не продлевает', async () => {
    const { answers, world, pressDone } = setup();
    world.sessions.demo.choices = choices('c1', [Q(1, 'ab')]);
    const { frame } = await pressDone(1);
    world.box = '1a';
    for (const ms of [40, 40, 19]) {
      world.time += ms;
      const { status, body } = await answers.press(1, frame.version);
      expect(status).toBe(409);
      expect(body.version).toBe(frame.version);
    }
    world.time += 1;
    expect((await pressDone(1, frame.version)).outcome).toEqual(SENT);
  });

  it('409 во время паузы отката её не укорачивает', async () => {
    const ctx = setup();
    const { answers, world, pressDone } = ctx;
    const { version } = answers.frame();
    world.raw = NO_MARK;
    const { outcome, frame } = await pressDone(1, version);
    expect(outcome).toEqual(REFUSED);
    world.raw = undefined;
    // Версия старая, показан вопрос: сам по себе такой 409 даёт лишь 100 мс.
    world.time += 100;
    expect((await answers.press(1, version)).status).toBe(409);
    await expectPause(ctx, frame.version, 900);
  });

  it('обычный опрос и 409 с прежней версией паузу не начинают', async () => {
    const { answers, world, finish } = setup();
    const { version } = answers.frame();
    expect((await answers.press(1, version)).status).toBe(200);
    world.time += 1000;
    world.active = 20;
    const other = answers.frame();
    // Очередь занята другим окном, кадр в ответе прежний.
    const busy = await answers.press(1, other.version);
    expect(busy.status).toBe(409);
    expect(busy.body.version).toBe(other.version);
    // Вернулись: опрос показал новый кадр, и его можно нажать сразу.
    world.active = 10;
    const back = answers.frame();
    expect(back.version).not.toBe(other.version);
    expect((await answers.press(1, back.version)).status).toBe(200);
    expect(await finish([version, back.version])).toEqual([SENT, SENT]);
  });

  it('клавиши пустые, потому что чтение ничего не вернуло, — пауза как перед Enter', async () => {
    const ctx = setup();
    const { answers, world, winMan, flush, outcomeOf } = ctx;
    world.sessions.demo.choices = choices('c1', [Q(1, 'ab')]);
    const { version } = answers.frame();
    winMan.claudeWtWindowChoices.mockImplementationOnce(() => null);
    const { status, body } = await answers.press(1, version);
    expect(status).toBe(200);
    expect(labels(body)).toEqual(BLANK);
    flush();
    expect(await outcomeOf(version)).toEqual(SENT);
    world.box = '1a';
    const frame = answers.frame();
    expect(labels(frame)[0]).toBe('Enter');
    await expectPause(ctx, frame.version, 100);
  });

  it('кадр не построен (чтение сорвалось) — самая долгая пауза', async () => {
    const ctx = setup();
    const { answers, world, winMan, flush, outcomeOf } = ctx;
    world.sessions.demo.choices = choices('c1', [Q(1, 'ab')]);
    const { version } = answers.frame();
    winMan.claudeWtWindowChoices.mockImplementationOnce(() => { throw new Error('сбой чтения'); });
    const { status, body } = await answers.press(1, version);
    expect(status).toBe(200);
    expect(labels(body)).toEqual(BLANK);
    flush();
    expect(await outcomeOf(version)).toEqual(SENT);
    world.box = '1a';
    const frame = answers.frame();
    expect(labels(frame)[0]).toBe('Enter');
    await expectPause(ctx, frame.version, 1000);
  });

  it('frame бросил исключение при приёме — пауза всё равно есть, и самая долгая', async () => {
    const ctx = setup();
    const { answers, world, randomId, flush, outcomeOf } = ctx;
    world.sessions.demo.choices = choices('c1', [Q(1, 'ab')]);
    const { version } = answers.frame();
    // Первая версия — при приёме нажатия, вторая — у нового кадра.
    randomId.mockImplementationOnce(() => 'v-accepted').mockImplementationOnce(() => { throw new Error('сбой кадра'); });
    await expect(answers.press(1, version)).rejects.toThrow('сбой кадра');
    flush();
    expect(await outcomeOf(version)).toEqual(SENT);
    world.box = '1a';
    const frame = answers.frame();
    expect(labels(frame)[0]).toBe('Enter');
    await expectPause(ctx, frame.version, 1000);
  });

  it('frame бросил исключение при откате — пауза всё равно есть', async () => {
    const ctx = setup();
    const { answers, world, randomId, flush, outcomeOf } = ctx;
    const { version } = answers.frame();
    const { body } = await answers.press(1, version);
    world.raw = NO_MARK;
    randomId.mockImplementationOnce(() => { throw new Error('сбой кадра'); });
    flush();
    expect(await outcomeOf(version)).toEqual(REFUSED);
    world.raw = undefined;
    const frame = answers.frame();
    expect(labels(frame)).toEqual(['1a', '1b', '', '', '']);
    expect([version, body.version]).not.toContain(frame.version);
    await expectPause(ctx, frame.version, 1000);
  });

  describe('долгий синхронный кусок печати', () => {
    // Пока служба занята, нажатие ждёт в сокете. Часы, сдвинутые в `on.fresh` и
    // `start.*`, — это такая занятость, а в остальных `on.*` — только ожидание.
    const ONE = [Q(1, 'ab')];

    /** Принять `1a`, настроить мир через `prepare` и напечатать. Поле уже с ответом. */
    const typeFirst = async (ctx, questions, prepare) => {
      const { answers, world, flush, outcomeOf } = ctx;
      world.sessions.demo.choices = choices('c1', questions);
      const { version } = answers.frame();
      const { status, body } = await answers.press(1, version);
      expect(status).toBe(200);
      world.box = '1a';
      prepare(world);
      flush();
      expect(await outcomeOf(version)).toEqual(SENT);
      Object.assign(world, { on: {}, start: {}, send: ok });
      return body;
    };

    it('чтение 520 мс после последнего ответа: ждавшее нажатие Enter не нажимает; 619 мс — 409, 620 мс — 200', async () => {
      const ctx = setup();
      const { answers, world, sends, flush, settle, pressDone } = ctx;
      world.sessions.demo.choices = choices('c1', ONE);
      const { body } = await answers.press(1, answers.frame().version);
      expect(labels(body)[0]).toBe('Enter');
      const shownAt = world.time;
      world.box = '1a';
      world.on.fresh = () => { world.time += 520; };
      flush();
      // Чтение закончилось, печать ещё нет: служба берётся за ждавший запрос.
      expect(world.time).toBe(shownAt + 520);
      expect((await answers.press(1, body.version)).status).toBe(409);
      await settle();
      expect((await answers.press(1, body.version)).status).toBe(409);
      world.on = {};
      world.time = shownAt + 619;
      expect((await answers.press(1, body.version)).status).toBe(409);
      await settle();
      expect(sends()).toEqual([['send', 42, 0, '1a ', { paste: true }]]);

      world.time = shownAt + 620;
      const { accepted, outcome } = await pressDone(1, body.version);
      expect(accepted.status).toBe(200);
      expect(outcome).toEqual(SENT);
      expect(sends().slice(1)).toEqual([['send', 42, 0, '\r', { paste: false }]]);
    });

    it.each([
      ['2a', 99, 1, undefined],
      ['2a', 100, 100, undefined],
      ['Enter', 99, 1, ONE],
      ['Enter', 100, 100, ONE],
    ])('показан %s, проверка %i мс — осталось %i мс', async (shown, spent, left, questions) => {
      const ctx = setup();
      const body = await typeFirst(ctx, questions, (world) => {
        world.on.fresh = () => { world.time += spent; };
      });
      expect(labels(body)[0]).toBe(shown);
      await expectPause(ctx, body.version, left);
    });

    it('начался за 1 мс до конца паузы — продлевает её на всё своё время', async () => {
      const ctx = setup();
      const body = await typeFirst(ctx, ONE, (world) => {
        world.time += 99;
        world.on.fresh = () => { world.time += 520; };
      });
      await expectPause(ctx, body.version, 1);
    });

    it('начался, когда пауза уже кончилась, — новой не начинает, даже если часы чуть перевели назад', async () => {
      const ctx = setup();
      const body = await typeFirst(ctx, ONE, (world) => {
        world.time += 100;
        world.on.fresh = () => { world.time += 520; };
      });
      // Сдвинься конец паузы, он пришёлся бы ровно на конец куска. Без перевода
      // часов этого не увидеть: время на них всегда не меньше.
      ctx.world.time -= 1;
      const { accepted, outcome } = await ctx.pressDone(1, body.version);
      expect(accepted.status).toBe(200);
      expect(outcome).toEqual(SENT);
      expect(ctx.sends().map(([, , , text]) => text)).toEqual(['1a ', '\r']);
    });

    it.each(['list', 'getText', 'send'])('запуск %s 300 мс продлевает паузу', async (name) => {
      const ctx = setup();
      const body = await typeFirst(ctx, ONE, (world) => {
        world.start[name] = () => { world.time += 300; };
      });
      await expectPause(ctx, body.version, 100);
    });

    it.each(['list', 'getText', 'send'])('ожидание %s 300 мс паузу не продлевает', async (name) => {
      const ctx = setup();
      const body = await typeFirst(ctx, ONE, (world) => {
        world.on[name] = () => { world.time += 300; };
      });
      await expectPause(ctx, body.version, 0);
    });

    // После отказа это не проверить: пауза отката всё равно не короче. Отправка
    // же бросила исключение, но ответ нашёлся в поле, и отката нет.
    it('бросил исключение — пауза всё равно продлевается', async () => {
      const ctx = setup();
      const body = await typeFirst(ctx, ONE, (world) => {
        world.start.send = () => {
          world.time += 300;
          throw new Error('сбой запуска');
        };
      });
      await expectPause(ctx, body.version, 100);
    });

    it.each([
      ['запуск', 100, 'start'],
      ['ожидание', 0, 'on'],
    ])('чтение поля после неясной отправки: %s 300 мс — осталось %i мс', async (_name, left, hook) => {
      const ctx = setup();
      const body = await typeFirst(ctx, ONE, (world) => {
        world.send = () => {
          world[hook].getText = () => { world.time += 300; };
          return { ok: false, unknown: true, reason: 'таймаут' };
        };
      });
      expect(ctx.calls.map(([name]) => name)).toEqual(['list', 'getText', 'send', 'getText']);
      await expectPause(ctx, body.version, left);
    });

    // Пока Enter ждёт ответы, идёт пауза пустых клавиш: 100 мс от его приёма.
    // Первое перечитывание — на 50-й мс, так что кусок в 300 мс начинается во время
    // неё. После Enter пришёл новый ответ, и паузу видно по его вопросу.
    it.each([
      ['запуск перечитывания экрана', 50, 'start', 'getText'],
      ['ожидание перечитывания экрана', 0, 'on', 'getText'],
      ['повторная проверка', 50, 'on', 'fresh'],
    ])('Enter ждал ответы, %s 300 мс — осталось %i мс', async (_name, left, hook, call) => {
      const ctx = setup();
      const { answers, world, calls, sends, pressSeries, finish } = ctx;
      const { versions, body } = await pressSeries([1, 2, 2], 500);
      expect(labels(body)).toEqual(BLANK);
      world.on.sleep = () => {
        world.box = '1a 2b';
        world[hook][call] = () => {
          calls.push(['долго', call]);
          world.time += 300;
        };
      };
      expect(await finish(versions)).toEqual([SENT, SENT, SENT]);
      expect(calls.filter(([name]) => name === 'долго')).toEqual([['долго', call]]);
      expect(sends().map(([, , , text]) => text)).toEqual(['1a ', '2b ', '\r']);

      Object.assign(world, { on: {}, start: {} });
      world.sessions.demo.choices = choices('c2');
      const next = answers.frame();
      expect(labels(next)[0]).toBe('1a');
      await expectPause(ctx, next.version, left);
    });
  });
});

describe('Enter на клавише последнего ответа', () => {
  const FIVE = [Q(1, 'abcde'), Q(2, 'abcde')];
  /** Что на клавишах, когда Enter показан на `key`. */
  const enterOn = (key) => BLANK.map((blank, i) => (i === key - 1 ? 'Enter' : blank));

  it.each([1, 2, 3, 4, 5])('последний ответ клавишей %i — Enter на ней же, и нажимается только там', async (key) => {
    const { answers, world, sends, pressNow, pressDone } = setup();
    world.sessions.demo.choices = choices('c1', FIVE);
    // Клавиша первого ответа другая: важна только последняя.
    const before = (key % 5) + 1;
    expect((await pressNow(before)).outcome).toEqual(SENT);
    const { accepted, outcome, frame } = await pressNow(key);
    expect(outcome).toEqual(SENT);
    // Место одно и то же, пока ответ в очереди и когда он уже напечатан.
    expect(labels(accepted.body)).toEqual(enterOn(key));
    expect(labels(frame)).toEqual(enterOn(key));
    expect(frame.version).toBe(accepted.body.version);

    world.box = `1${'abcde'[before - 1]} 2${'abcde'[key - 1]}`;
    world.time += 1000;
    for (const other of [1, 2, 3, 4, 5].filter((k) => k !== key)) {
      expect((await answers.press(other, frame.version)).status).toBe(409);
    }
    const enter = await pressDone(key, frame.version);
    expect(enter.outcome).toEqual(SENT);
    expect(sends().slice(2)).toEqual([['send', 42, 0, '\r', { paste: false }]]);
    expect(labels(enter.frame)).toEqual(BLANK);
  });

  it.each([2, 3, 4])('двойное нажатие клавиши %i не нажимает Enter: 99 мс — 409, 100 мс — 200', async (key) => {
    const { answers, world, sends, settle, pressDone } = setup();
    world.sessions.demo.choices = choices('c1', [Q(1, 'abcd')]);
    const { body } = await answers.press(key, answers.frame().version);
    expect(labels(body)).toEqual(enterOn(key));
    const text = `1${'abcd'[key - 1]} `;
    world.box = text;
    expect((await answers.press(key, body.version)).status).toBe(409);
    await settle();
    world.time += 99;
    expect((await answers.press(key, body.version)).status).toBe(409);
    await settle();
    expect(sends()).toEqual([['send', 42, 0, text, { paste: true }]]);
    world.time += 1;
    expect((await pressDone(key, body.version)).outcome).toEqual(SENT);
    expect(sends().slice(1)).toEqual([['send', 42, 0, '\r', { paste: false }]]);
  });

  it('409 показал Enter не на первой клавише — пауза тоже 100 мс', async () => {
    const { answers, world, sends, settle, pressNow } = setup();
    world.sessions.demo.choices = choices('c1', [Q(1, 'abcd')]);
    const { frame } = await pressNow(3);
    world.box = '1c';
    world.time += 1000;
    const stale = await answers.press(3, 'v-old');
    expect(stale.status).toBe(409);
    expect(labels(stale.body)).toEqual(enterOn(3));
    expect(stale.body.version).toBe(frame.version);
    world.time += 99;
    expect((await answers.press(3, frame.version)).status).toBe(409);
    await settle();
    expect(sends()).toHaveLength(1);
    world.time += 1;
    expect((await answers.press(3, frame.version)).status).toBe(200);
  });

  it('Enter не ушёл — после отката он на той же клавише и нажимается', async () => {
    const { world, sends, pressNow } = setup();
    world.sessions.demo.choices = choices('c1', FIVE);
    await pressNow(1);
    await pressNow(3);
    world.box = '';
    const refused = await pressNow(3);
    expect(refused.outcome).toEqual(REFUSED);
    expect(labels(refused.frame)).toEqual(enterOn(3));
    world.box = '1a 2c';
    expect((await pressNow(3)).outcome).toEqual(SENT);
    expect(sends().at(-1)).toEqual(['send', 42, 0, '\r', { paste: false }]);
  });

  it('последний ответ не ушёл, нажали другой вариант — Enter на новой клавише', async () => {
    const { world, pressNow } = setup();
    world.sessions.demo.choices = choices('c1', FIVE);
    await pressNow(1);
    world.raw = NO_MARK;
    const refused = await pressNow(4);
    expect(refused.outcome).toEqual(REFUSED);
    expect(labels(refused.accepted.body)).toEqual(enterOn(4));
    expect(labels(refused.frame)).toEqual(['2a', '2b', '2c', '2d', '2e']);
    world.raw = undefined;
    expect(labels((await pressNow(2)).frame)).toEqual(enterOn(2));
  });

  it('у каждой сессии своя клавиша: место не теряется, пока активно другое окно', async () => {
    const { answers, world, pressNow } = setup();
    world.sessions.demo.choices = choices('c1', [Q(1, 'abcd')]);
    world.sessions.other.choices = choices('c1', [Q(1, 'abcd')]);
    await pressNow(2);
    world.active = 20;
    world.panes = [{ pane_id: 0, title: 'other' }];
    expect(labels((await pressNow(4)).frame)).toEqual(enterOn(4));
    world.active = 10;
    expect(labels(answers.frame())).toEqual(enterOn(2));
  });
});

describe('press: Enter сразу после ответов', () => {
  const NOT_ALL = { result: 'refused', reason: 'в поле ввода не все ответы' };
  const TOO_LATE = { result: 'refused', reason: 'нажатие ждало слишком долго' };
  const WAIT_500 = Array(10).fill([50]);

  /** Принять 1a, 2b и Enter, потом напечатать. Результаты по порядку. */
  const runSeries = async ({ pressSeries, finish }) => {
    const { versions, body } = await pressSeries([1, 2, 2], 500);
    expect(labels(body)).toEqual(BLANK);
    return finish(versions);
  };
  const texts = ({ sends }) => sends().map(([, , , text]) => text);
  /** Что вызывалось после отправки последнего ответа, то есть ради Enter. */
  const enterCalls = ({ calls }) => {
    const last = calls.findLastIndex(([name, , , text]) => name === 'send' && text !== '\r');
    return calls.slice(last + 1).map(([name]) => name);
  };

  it('ответы уже в поле — уходит без ожидания', async () => {
    const ctx = setup();
    ctx.world.box = '1a 2b';
    expect(await runSeries(ctx)).toEqual([SENT, SENT, SENT]);
    expect(texts(ctx)).toEqual(['1a ', '2b ', '\r']);
    expect(ctx.sleep).not.toHaveBeenCalled();
    expect(enterCalls(ctx)).toEqual(['list', 'getText', 'send']);
    expect(ctx.logs.at(-1)).toMatch(/отправлено \(queue 0 мс, check 0 мс, list 0 мс, get-text 0 мс, send 0 мс, loop 0 мс\)$/);
  });

  it('ответы появились позже — ждёт их и перед отправкой снова проверяет сессию', async () => {
    const ctx = setup();
    const { world, calls, sleep } = ctx;
    world.on.fresh = () => { calls.push(['check']); };
    world.on.sleep = () => { if (sleep.mock.calls.length === 2) world.box = '1a 2b'; };
    expect(await runSeries(ctx)).toEqual([SENT, SENT, SENT]);
    expect(texts(ctx)).toEqual(['1a ', '2b ', '\r']);
    expect(sleep.mock.calls).toEqual([[50], [50]]);
    expect(enterCalls(ctx)).toEqual([
      'check', 'list', 'getText', 'sleep', 'getText', 'sleep', 'getText', 'check', 'send',
    ]);
  });

  it.each([
    ['поле пустое', ''],
    ['только первый', '1a'],
    ['только последний', '2b'],
    ['после ответов дописано', '1a 2b и ещё'],
  ])('ответы не появились, %s — через 500 мс отказ, на доске снова Enter', async (_name, box) => {
    const ctx = setup();
    ctx.world.box = box;
    expect(await runSeries(ctx)).toEqual([SENT, SENT, NOT_ALL]);
    expect(texts(ctx)).toEqual(['1a ', '2b ']);
    expect(ctx.sleep.mock.calls).toEqual(WAIT_500);
    expect(labels(ctx.answers.frame())).toEqual(['', 'Enter', '', '', '']);
  });

  it('ответы перенеслись на вторую строку поля — видит их', async () => {
    const ctx = setup();
    ctx.world.box = '1a\n  2b';
    expect(await runSeries(ctx)).toEqual([SENT, SENT, SENT]);
    expect(ctx.sleep).not.toHaveBeenCalled();
  });

  it('ожидание ограничено временем: медленных чтений меньше', async () => {
    const ctx = setup();
    const { world, sleep } = ctx;
    world.on.sleep = () => { world.on.getText = () => { world.time += 200; }; };
    expect(await runSeries(ctx)).toEqual([SENT, SENT, NOT_ALL]);
    // Два раза по 50 + 200 мс.
    expect(sleep.mock.calls).toEqual([[50], [50]]);
    expect(enterCalls(ctx)).toEqual(['list', 'getText', 'sleep', 'getText', 'sleep', 'getText']);
  });

  it('первое чтение в ожидание не входит', async () => {
    const ctx = setup();
    const { world, sleep } = ctx;
    world.on.send = () => { world.on.getText = () => { world.time += 600; }; };
    world.on.sleep = () => {
      world.on.getText = undefined;
      world.box = '1a 2b';
    };
    expect(await runSeries(ctx)).toEqual([SENT, SENT, SENT]);
    expect(sleep.mock.calls).toEqual([[50]]);
  });

  it.each([
    ['сменилось окно', 'активно другое окно', (world) => { world.active = 20; }],
    ['сменилось окно во время повторной проверки', 'активно другое окно', (world) => {
      world.on.fresh = () => { world.active = 20; };
    }],
    ['пришёл новый ответ', 'пришёл новый ответ', (world) => { world.sessions.demo.choices = choices('c2'); }],
    ['агент стал active', 'агент не ждёт ответа', (world) => { world.sessions.demo.state = 'active'; }],
    ['вместо поля открылся диалог', 'на экране нет поля ввода', (world) => { world.box = null; }],
    ['пропала метка ответа', 'на экране не видно этого ответа', (world) => { world.raw = NO_MARK; }],
    ['экран не прочитан', 'экран не прочитан', (world) => { world.textFails = { ok: false, reason: 'таймаут' }; }],
    ['чтение бросило исключение', 'проверка сорвалась', (world) => {
      world.on.getText = () => { throw new Error('сбой'); };
    }],
  ])('пока ждали, %s — Enter не уходит и дольше не ждёт', async (_name, reason, change) => {
    const ctx = setup();
    const { world, sleep, logs } = ctx;
    world.on.sleep = () => {
      // Сами ответы появились, так что отказ — только из-за `change`.
      world.box = '1a 2b';
      change(world);
    };
    expect(await runSeries(ctx)).toEqual([SENT, SENT, { result: 'refused', reason }]);
    expect(texts(ctx)).toEqual(['1a ', '2b ']);
    expect(sleep).toHaveBeenCalledOnce();
    expect(logs.at(-1)).toContain(', wait 50 мс');
  });

  const slow = {
    'перечитывание экрана': (world, ms) => { world.on.getText = () => { world.time += ms; }; },
    'повторную проверку': (world, ms) => { world.on.fresh = () => { world.time += ms; }; },
  };
  it.each(Object.keys(slow).flatMap((name) => [
    [name, 3000, SENT, ['1a ', '2b ', '\r']],
    [name, 3001, TOO_LATE, ['1a ', '2b ']],
  ]))('срок 3 с действует и на ожидание: время ушло на %s, всего %i мс', async (name, ms, expected, sent) => {
    const ctx = setup();
    const { world } = ctx;
    world.on.sleep = () => {
      world.box = '1a 2b';
      slow[name](world, ms - 50);
    };
    expect(await runSeries(ctx)).toEqual([SENT, SENT, expected]);
    expect(texts(ctx)).toEqual(sent);
  });

  it('после ожидания между повторной проверкой и send нет ни одной микрозадачи', async () => {
    const ctx = setup();
    const { world, wezterm } = ctx;
    let gap = true;
    world.on.sleep = () => {
      world.box = '1a 2b';
      world.on.fresh = () => {
        gap = false;
        queueMicrotask(() => { gap = true; });
      };
    };
    let gapAtSend;
    const send = wezterm.send.getMockImplementation();
    wezterm.send.mockImplementation((...args) => {
      gapAtSend = gap;
      return send(...args);
    });
    expect(await runSeries(ctx)).toEqual([SENT, SENT, SENT]);
    expect(texts(ctx).at(-1)).toBe('\r');
    expect(gapAtSend).toBe(false);
  });

  // Enter показан раньше, чем закончилась отправка последнего ответа. Поэтому
  // после неё может пройти меньше 500 мс, хотя пауза перед Enter уже вышла.
  const confirmed = {
    'отправки последнего ответа': (world) => { world.on.send = () => { world.time += 1; }; },
    'того, как ответ нашёлся в поле после неясной отправки': (world) => {
      world.on.getText = () => { world.time += 1; };
      world.send = (text) => {
        world.box += text;
        return { ok: false, unknown: true, reason: 'таймаут' };
      };
    },
  };
  it.each(Object.keys(confirmed).flatMap((name) => [
    [499, name, NOT_ALL, WAIT_500],
    [500, name, SENT, []],
  ]))('одиночный Enter с дописанным текстом, через %i мс после %s', async (ms, name, expected, sleeps) => {
    const { world, sleep, pressSeries, finish, pressDone } = setup();
    const { versions, body } = await pressSeries([1, 2]);
    confirmed[name](world);
    expect(await finish(versions)).toEqual([SENT, SENT]);

    Object.assign(world, { on: {}, send: () => ({ ok: true }), box: '1a 2b и ещё' });
    world.time += ms;
    const { accepted, outcome } = await pressDone(2, body.version);
    expect(accepted.status).toBe(200);
    expect(outcome).toEqual(expected);
    expect(sleep.mock.calls).toEqual(sleeps);
  });

  it('одиночный Enter с пустым полем — отказ сразу, без ожидания', async () => {
    const { world, sleep, pressSeries, finish, pressDone } = setup();
    const { versions, body } = await pressSeries([1, 2]);
    expect(await finish(versions)).toEqual([SENT, SENT]);
    world.time += 500;
    expect((await pressDone(2, body.version)).outcome).toEqual({ result: 'refused', reason: 'поле ввода пустое' });
    expect(sleep).not.toHaveBeenCalled();
  });

  it('Enter после отката — уже одиночный, работает', async () => {
    const ctx = setup();
    const { world, answers, sleep, pressDone } = ctx;
    world.box = '1a';
    expect(await runSeries(ctx)).toEqual([SENT, SENT, NOT_ALL]);
    sleep.mockClear();
    world.time += 1000;
    const { accepted, outcome } = await pressDone(2, answers.frame().version);
    expect(accepted.status).toBe(200);
    expect(outcome).toEqual(SENT);
    expect(texts(ctx)).toEqual(['1a ', '2b ', '\r']);
    expect(sleep).not.toHaveBeenCalled();
  });

  it('новая серия не помнит старую', async () => {
    const ctx = setup();
    const { world, sleep, pressSeries, finish } = ctx;
    const old = await pressSeries([1, 2]);
    expect(await finish(old.versions)).toEqual([SENT, SENT]);
    world.sessions.demo.choices = choices('c2', [Q(1, 'ab')]);
    world.box = '1a';
    world.time += 500;
    const { versions } = await pressSeries([1, 1], 500);
    expect(await finish(versions)).toEqual([SENT, SENT]);
    expect(texts(ctx)).toEqual(['1a ', '2b ', '1a ', '\r']);
    expect(sleep).not.toHaveBeenCalled();
  });

  it('очередь опустела — следующий ответ начинает новую серию: прежний могли поправить', async () => {
    const ctx = setup();
    const { world, sleep, pressSeries, finish, pressDone } = ctx;
    expect((await pressDone(1)).outcome).toEqual(SENT);
    world.box = '1a, но синим. 2b';
    world.time += 100;
    const { versions } = await pressSeries([2, 2], 500);
    expect(await finish(versions)).toEqual([SENT, SENT]);
    expect(texts(ctx)).toEqual(['1a ', '2b ', '\r']);
    expect(sleep).not.toHaveBeenCalled();
  });

  it('ответ другой сессии только что ушёл — Enter этой с ним не сверяется', async () => {
    const ctx = setup();
    const { world, answers, sleep, pressNow, pressDone } = ctx;
    world.sessions.demo.choices = choices('c1', [Q(1, 'ab')]);
    // Тот же choices.id: отличается только сессия.
    world.sessions.other.choices = choices('c1');
    expect((await pressNow(1)).outcome).toEqual(SENT);
    world.active = 20;
    world.panes = [{ pane_id: 0, title: 'other' }];
    expect((await pressNow(2)).outcome).toEqual(SENT);

    world.active = 10;
    world.panes = undefined;
    world.box = 'набрано';
    world.time += 100;
    expect(labels(answers.frame())[0]).toBe('Enter');
    expect((await pressDone(1)).outcome).toEqual(SENT);
    expect(sleep).not.toHaveBeenCalled();
  });

  it('Enter из очереди сверяется, даже если часы перевели назад', async () => {
    const ctx = setup();
    const { world } = ctx;
    world.box = '1a';
    // По часам ответ ушёл задолго до приёма Enter.
    world.send = (text) => {
      if (text === '2b ') world.time -= 60_000;
      return { ok: true };
    };
    expect(await runSeries(ctx)).toEqual([SENT, SENT, NOT_ALL]);
    expect(texts(ctx)).toEqual(['1a ', '2b ']);
  });

  it.each([
    ['дождался', '1a 2b', /: отправлено \(queue 500 мс, check 15 мс, list 0 мс, get-text 30 мс, wait 80 мс, check 15 мс, send 0 мс, loop 0 мс\)$/],
    ['не дождался', '1a', /: отказ — в поле ввода не все ответы \(queue 500 мс, check 15 мс, list 0 мс, get-text 30 мс, wait 560 мс, loop 0 мс\)$/],
  ])('в журнале всё ожидание — одно поле: %s', async (_name, box, line) => {
    const { world, logs, pressSeries, flush, outcomeOf } = setup();
    const { versions } = await pressSeries([1, 2, 2], 500);
    world.send = (text) => {
      if (text === '2b ') {
        world.time += 500;
        world.on.fresh = () => { world.time += 15; };
        world.on.getText = () => { world.time += 30; };
      }
      return { ok: true };
    };
    world.on.sleep = () => { world.box = box; };
    flush();
    await outcomeOf(versions[2]);
    expect(logs.at(-1)).toMatch(line);
  });
});

describe('press: новый ответ во время send', () => {
  it.each([['опроса в это время не было', false], ['опрос был', true]])('%s — начинается с первого вопроса', async (_n, polled) => {
    const { answers, world, pressDone } = setup();
    let during;
    world.on.send = () => {
      world.sessions.demo.choices = choices('c2');
      if (polled) during = labels(answers.frame());
    };
    const { accepted, outcome, frame } = await pressDone(1);
    expect(accepted.status).toBe(200);
    expect(outcome).toEqual(SENT);
    if (polled) expect(during).toEqual(['1a', '1b', '', '', '']);
    expect(labels(frame)).toEqual(['1a', '1b', '', '', '']);
    expect(labels(answers.frame())).toEqual(['1a', '1b', '', '', '']);
  });

  it('окно сменилось во время send — шаг сдвинут у той сессии, в которую печатали', async () => {
    const { answers, world, pressDone } = setup();
    world.on.send = () => {
      world.active = 20;
      answers.frame();
    };
    const { accepted, outcome, frame } = await pressDone(1);
    expect(accepted.status).toBe(200);
    expect(outcome).toEqual(SENT);
    expect(labels(frame)).toEqual(['1a', '1b', '', '', '']);
    world.active = 10;
    expect(labels(answers.frame())).toEqual(['2a', '2b', '2c', '', '']);
  });
});

describe('press: журнал', () => {
  it('до отправки и после неё: сессия, клавиша, текст, результат и время', async () => {
    const { world, logs, wezterm, pressDone } = setup();
    world.on.list = () => { world.time += 40; };
    world.on.getText = () => { world.time += 30; };
    world.on.send = () => { world.time += 50; };
    const send = wezterm.send.getMockImplementation();
    let before;
    wezterm.send.mockImplementation((...args) => {
      before = [...logs];
      return send(...args);
    });
    const { accepted, outcome } = await pressDone(2);
    expect(before).toHaveLength(1);
    for (const part of ['sess-demo', 'клавиша 2', '"1b "', 'list 40 мс', 'get-text 30 мс']) expect(before[0]).toContain(part);
    expect(logs).toHaveLength(2);
    for (const part of ['sess-demo', 'клавиша 2', '"1b "', 'отправлено', 'list 40 мс', 'get-text 30 мс', 'send 50 мс']) {
      expect(logs[1]).toContain(part);
    }
    expect(JSON.stringify([accepted.body, outcome])).not.toContain('sess-');
  });

  it('ожидание в очереди, проверка сессии и задержка цикла — в каждой строке, порядок полей прежний', async () => {
    const { answers, world, logs, winMan, flush, outcomeOf } = setup();
    const choicesOf = winMan.claudeWtWindowChoices.getMockImplementation();
    winMan.claudeWtWindowChoices.mockImplementation((win, opts) => {
      if (opts?.fresh) world.time += 15;
      return choicesOf(win, opts);
    });
    world.on.list = () => { world.time += 40; world.loop = 25; };
    world.on.send = () => { world.loop = 120; };
    const { version } = answers.frame();
    await answers.press(1, version);
    world.time += 250;
    flush();
    expect(await outcomeOf(version)).toEqual(SENT);
    expect(logs[0]).toMatch(/: отправляю \(queue 250 мс, check 15 мс, list 40 мс, get-text 0 мс, loop 25 мс\)$/);
    expect(logs[1]).toMatch(
      /: отправлено \(queue 250 мс, check 15 мс, list 40 мс, get-text 0 мс, send 0 мс, loop 120 мс\)$/,
    );
  });

  it('при отказе проверки её время тоже видно', async () => {
    const { answers, world, logs, pressDone } = setup();
    const { version } = answers.frame();
    world.active = 20;
    await pressDone(1, version);
    expect(logs[0]).toMatch(/отказ — активно другое окно \(queue 0 мс, check 0 мс, loop 0 мс\)$/);
  });

  it('за циклом следят только во время печати', async () => {
    const { answers, world, watchLoop, stopLoop, settle, flush, outcomeOf } = setup();
    const { version } = answers.frame();
    await answers.press(1, 'старая');
    await settle();
    expect(watchLoop).not.toHaveBeenCalled();
    world.time += 100; // отказ показал вопрос
    let stopsAtList;
    world.on.list = () => { stopsAtList = stopLoop.mock.calls.length; };
    await answers.press(1, version);
    expect(watchLoop).not.toHaveBeenCalled();
    flush();
    expect(await outcomeOf(version)).toEqual(SENT);
    expect(stopsAtList).toBe(0);
    expect(watchLoop).toHaveBeenCalledOnce();
    expect(stopLoop).toHaveBeenCalledOnce();
  });

  it.each([
    ['отказа', ({ world }) => { world.active = 20; }, REFUSED],
    ['отказа запуска WezTerm', ({ world }) => {
      world.send = () => ({ ok: false, unknown: false, reason: 'нет' });
    }, REFUSED],
    ['неясной отправки', ({ world }) => {
      world.send = () => ({ ok: false, unknown: true, reason: 'таймаут' });
    }, UNCLEAR],
    ['исключения', ({ log }) => { log.mockImplementation(() => { throw new Error('сбой'); }); }, UNCLEAR],
  ])('слежение за циклом останавливается и после %s', async (_name, change, expected) => {
    const ctx = setup();
    const { version } = ctx.answers.frame();
    change(ctx);
    expect((await ctx.pressDone(1, version)).outcome).toEqual(expected);
    expect(ctx.watchLoop).toHaveBeenCalledOnce();
    expect(ctx.stopLoop).toHaveBeenCalledOnce();
  });

  it('Enter в журнале — словом', async () => {
    const { world, logs, pressNow } = setup();
    world.sessions.demo.choices = choices('c1', [Q(1, 'ab')]);
    expect((await pressNow(1)).outcome).toEqual(SENT);
    logs.length = 0;
    world.box = '1a';
    expect((await pressNow(1)).outcome).toEqual(SENT);
    expect(logs).toHaveLength(2);
    for (const line of logs) expect(line).toContain('Enter');
  });
});

describe('команды: сессия без вопросов в review или idle', () => {
  const cmd = (label, text) => ({ label, text });
  const CMDS = [
    cmd('log', '/worklog'), cmd('close', '/close-task'), cmd('brs', '/brainstorming'),
    cmd('head', '/head-session auto coord'), cmd('compact', '/compact'),
  ];
  const LABELS = ['log', 'close', 'brs', 'head', 'compact'];
  /** Сессия demo без вопросов, с командами. */
  const idle = (over = {}) => session('sess-demo', 'demo', { state: 'idle', choices: null, commands: CMDS, ...over });
  const withCommands = (over) => {
    const ctx = setup();
    ctx.world.sessions.demo = idle(over);
    return ctx;
  };

  describe('кадр', () => {
    it.each(['review', 'idle'])('%s без choices — команды по порядку', (state) => {
      const { answers } = withCommands({ state });
      expect(labels(answers.frame())).toEqual(LABELS);
    });

    it('шестая команда не видна; меньше пяти — остальные пустые', () => {
      const { answers, world } = withCommands({ commands: [...CMDS, cmd('six', '/six')] });
      expect(labels(answers.frame())).toEqual(LABELS);
      world.sessions.demo.commands = CMDS.slice(0, 2);
      expect(labels(answers.frame())).toEqual(['log', 'close', '', '', '']);
      world.sessions.demo.commands = [];
      expect(labels(answers.frame())).toEqual(BLANK);
      delete world.sessions.demo.commands;
      expect(labels(answers.frame())).toEqual(BLANK);
    });

    it.each(['active', 'question', null])('state %s — команд нет', (state) => {
      const { answers } = withCommands({ state });
      expect(labels(answers.frame())).toEqual(BLANK);
    });

    it('пока есть вопросы — вопросы, а не команды', () => {
      const { answers } = withCommands({ state: 'review', choices: choices() });
      expect(labels(answers.frame())).toEqual(['1a', '1b', '', '', '']);
    });

    it('ждёт Enter после ответов и после Enter, пока хук не переписал state, — команд нет', async () => {
      const { answers, world, pressNow } = withCommands({ state: 'review', choices: choices('c1', [Q(1, 'ab')]) });
      await pressNow(1);
      expect(labels(answers.frame())).toEqual(['Enter', '', '', '', '']);
      world.box = '1a';
      expect((await pressNow(1)).outcome).toEqual(SENT);
      expect(labels(answers.frame())).toEqual(BLANK);
    });

    it('у клавиши команды свой фон', () => {
      const { answers, world } = withCommands();
      const fill = (frame, i) => frame.keys[i].svg.match(/<rect[^>]*fill="(#[0-9a-f]{6})"/)[1];
      const command = fill(answers.frame(), 0);
      world.sessions.demo = session('sess-demo', 'demo');
      expect(fill(answers.frame(), 0)).not.toBe(command);
    });

    it('смена списка команд меняет версию', () => {
      const { answers, world } = withCommands();
      const before = answers.frame();
      expect(answers.frame().version).toBe(before.version);
      world.sessions.demo.commands = [cmd('log', '/worklog'), cmd('x', '/x')];
      const after = answers.frame();
      expect(after.version).not.toBe(before.version);
      expect(labels(after)).toEqual(['log', 'x', '', '', '']);
    });
  });

  describe('нажатие', () => {
    it('вставляет текст и перевод строки, не отправляя', async () => {
      const { world, sends, logs, pressNow } = withCommands();
      world.raw = NO_MARK; // меток у команды нет, экран без них — не повод отказать
      const { accepted, outcome } = await pressNow(2);
      expect(accepted.status).toBe(200);
      expect(outcome).toEqual(SENT);
      expect(sends()).toEqual([['send', 42, 0, '/close-task\n', { paste: true }]]);
      expect(logs.some((l) => /streamdock: команда, сессия sess-demo, клавиша 2/.test(l))).toBe(true);
    });

    it('в поле уже набран текст — вставка всё равно идёт (решение Стаса 03.12)', async () => {
      const { world, sends, pressNow } = withCommands();
      world.box = '/worklog\nсвой текст';
      expect((await pressNow(2)).outcome).toEqual(SENT);
      expect(sends()).toEqual([['send', 42, 0, '/close-task\n', { paste: true }]]);
    });

    it('серия из трёх разных команд подряд — три вставки по порядку', async () => {
      const { world, sends, pressSeries, finish } = withCommands();
      world.send = (text) => {
        world.box = `${world.box}${text}`;
        return { ok: true };
      };
      const { versions } = await pressSeries([1, 2, 3], 50);
      expect(await finish(versions)).toEqual([SENT, SENT, SENT]);
      expect(sends().map(([, , , text]) => text)).toEqual(['/worklog\n', '/close-task\n', '/brainstorming\n']);
    });

    it('другая клавиша сразу после нажатия принимается', async () => {
      const { answers, world } = withCommands();
      const first = await answers.press(1, answers.frame().version);
      expect(first.status).toBe(200);
      world.time += 1;
      expect((await answers.press(2, first.body.version)).status).toBe(200);
    });

    const cases = {
      'вместо поля ввода диалог разрешения': ({ world }) => { world.box = null; },
      'агент начал работу': ({ world }) => { world.fresh = idle({ state: 'active' }); },
      'агент спрашивает разрешения': ({ world }) => { world.fresh = idle({ state: 'question' }); },
      'пришли вопросы': ({ world }) => { world.fresh = idle({ state: 'review', choices: choices() }); },
      'на клавише уже другая команда': ({ world }) => { world.fresh = idle({ commands: CMDS.slice(1) }); },
      'команд больше нет': ({ world }) => { world.fresh = idle({ commands: [] }); },
      'активно другое окно': ({ world }) => { world.active = 20; },
      'окно сменилось, пока читался экран': ({ world }) => { world.on.getText = () => { world.active = 20; }; },
      'в окне другая сессия': ({ world }) => { world.fresh = idle({ sessionId: 'sess-new' }); },
      'чужой заголовок панели': ({ world }) => { world.panes = [{ pane_id: 0, title: '✳ чужая' }]; },
    };

    it.each(Object.entries(cases))('отказ без печати: %s', async (_name, change) => {
      const ctx = withCommands();
      const { version } = ctx.answers.frame();
      change(ctx);
      const { accepted, outcome } = await ctx.pressDone(1, version);
      expect(accepted.status).toBe(200);
      expect(outcome).toEqual(REFUSED);
      expect(ctx.sends()).toEqual([]);
    });

    it.each([
      ['поле заканчивается командой', 'свой текст\n/worklog\n', SENT],
      ['команда после набранного без переноса', 'текст/worklog', SENT],
      ['поле пустое', '', UNCLEAR],
      ['команда не в конце', '/worklog\nпотом текст', UNCLEAR],
    ])('неясная отправка: %s', async (_name, box, expected) => {
      const ctx = withCommands();
      ctx.world.send = () => {
        ctx.world.box = box;
        return { ok: false, unknown: true, reason: 'таймаут' };
      };
      expect((await ctx.pressNow(1)).outcome).toEqual(expected);
      expect(ctx.sends()).toHaveLength(1);
    });

    it('дребезг той же клавиши: до 100 мс — 409 и одна вставка, с 100 мс — снова вставка', async () => {
      const { answers, world, sends, settle } = withCommands();
      const first = await answers.press(1, answers.frame().version);
      expect(first.status).toBe(200);
      world.time += 99;
      const bounce = await answers.press(1, first.body.version);
      expect(bounce.status).toBe(409);
      await settle();
      expect(sends()).toHaveLength(1);
      world.time += 1;
      expect((await answers.press(1, bounce.body.version)).status).toBe(200);
      await settle();
      expect(sends().map(([, , , text]) => text)).toEqual(['/worklog\n', '/worklog\n']);
    });

    it('другое окно, пока очередь команд первого не пуста, — 409: в очереди одно окно и сессия', async () => {
      const { answers, world } = withCommands();
      world.sessions.other = session('sess-other', 'other', { state: 'idle', choices: null, commands: CMDS });
      const first = await answers.press(1, answers.frame().version);
      expect(first.status).toBe(200);
      world.active = 20;
      world.time += 10;
      expect((await answers.press(1, answers.frame().version)).status).toBe(409);
    });

    it('команда не сдвигает шаги вопросов: новый ответ начинается с первого вопроса', async () => {
      const { answers, world, pressNow } = withCommands();
      expect((await pressNow(1)).outcome).toEqual(SENT);
      world.sessions.demo = idle({ state: 'review', choices: choices('c9') });
      expect(labels(answers.frame())).toEqual(['1a', '1b', '', '', '']);
    });
  });
});

describe('верхний ряд по состоянию сессии (решение Стаса 03.12)', () => {
  const cmd = (label, text) => ({ label, text });
  const CMDS = [cmd('log', '/worklog'), cmd('close', '/close-task'), cmd('brs', '/brainstorming'), cmd('head', '/head')];
  const idle = (over = {}) => session('sess-demo', 'demo', { state: 'review', choices: null, commands: CMDS, ...over });
  const withSession = (over) => {
    const ctx = setup();
    ctx.world.sessions.demo = idle(over);
    return ctx;
  };
  /** Кадр после фонового чтения экрана: первый запускает чтение, второй видит его итог. */
  const frameAfterRead = async (answers) => {
    answers.frame();
    await new Promise((resolve) => setImmediate(resolve));
    return answers.frame();
  };
  // Диалог разрешения Claude Code, как на экране 2.1.336 (замер 03.12), тексты придуманы.
  const dialogScreen = (question = 'Do you want to proceed?', options = ['Yes', 'Yes, and always allow', 'No'], {
    command = 'touch x', cursor = 0,
  } = {}) => [
    '● Придуманный вызов команды', RULE, ' Bash command', '', `   ${command}`, '', ` ${question}`,
    ...options.map((o, i) => `${i === cursor ? ' ❯' : '  '} ${i + 1}. ${o}`), '', ' Esc to cancel · Tab to amend', '',
  ].join('\n');

  describe('кадр', () => {
    it('ошибка API — только continue', () => {
      const { answers } = withSession({ apiError: true });
      expect(labels(answers.frame())).toEqual(['continue', '', '', '', '']);
    });

    it('ошибка API главнее свободного вопроса', () => {
      const { answers } = withSession({ apiError: true, freeQuestion: true });
      expect(labels(answers.frame())).toEqual(['continue', '', '', '', '']);
    });

    it('свободный вопрос — да, делай сам, за ними команды', () => {
      const { answers } = withSession({ freeQuestion: true });
      expect(labels(answers.frame())).toEqual(['да', 'делай сам', 'log', 'close', 'brs']);
    });

    it('свободный вопрос без команд — только да и делай сам', () => {
      const { answers } = withSession({ freeQuestion: true, commands: [] });
      expect(labels(answers.frame())).toEqual(['да', 'делай сам', '', '', '']);
    });

    it('вопросы с буквами главнее свободного вопроса и ошибки', () => {
      const { answers } = withSession({ freeQuestion: true, apiError: true, choices: choices() });
      expect(labels(answers.frame())).toEqual(['1a', '1b', '', '', '']);
    });

    it.each([['active'], [null]])('агент работает (%s) — пусто, экран не читается', (state) => {
      const { answers, calls } = withSession({ state, freeQuestion: true, apiError: true });
      expect(labels(answers.frame())).toEqual(BLANK);
      expect(calls).toEqual([]);
    });

    it('без новых полей (старый хук) — команды, как раньше', () => {
      const { answers } = withSession();
      expect(labels(answers.frame())).toEqual(['log', 'close', 'brs', 'head', '']);
    });
  });

  describe('диалог Claude Code', () => {
    it.each([
      ['разрешение (question)', { state: 'question' }],
      ['AskUserQuestion (active + question)', { state: 'active', question: true }],
    ])('%s — пункты с экрана на клавишах после чтения', async (_name, over) => {
      const { answers, world } = withSession(over);
      world.raw = dialogScreen();
      expect(labels(answers.frame())).toEqual(BLANK);
      expect(labels(await frameAfterRead(answers))).toEqual(['1 Yes', '2 Yes, and always allow', '3 No', '', '']);
    });

    it('экран диалога дочитан — onChange: пункты уходят в долгий опрос сразу', async () => {
      const { answers, world, onChange } = withSession({ state: 'question' });
      world.raw = dialogScreen();
      answers.frame();
      expect(onChange).not.toHaveBeenCalled();
      await new Promise((resolve) => setImmediate(resolve));
      expect(onChange).toHaveBeenCalledOnce();
    });

    it('экран дочитан, но кеш уже сброшен — onChange не зовётся', async () => {
      const { answers, world, onChange } = withSession({ state: 'question' });
      world.raw = dialogScreen();
      answers.frame();
      world.sessions.demo = idle({ state: 'active' });
      answers.frame();
      await new Promise((resolve) => setImmediate(resolve));
      expect(onChange).not.toHaveBeenCalled();
    });

    it('курсор на пункте со своим полем ввода — пусто: цифра напечаталась бы в поле', async () => {
      const { answers, world } = withSession({ state: 'active', question: true });
      world.raw = dialogScreen('Which?', ['Red', 'Green', 'Type something.'], { cursor: 2 });
      expect(labels(await frameAfterRead(answers))).toEqual(BLANK);
    });

    it('шестой пункт не виден', async () => {
      const { answers, world } = withSession({ state: 'question' });
      world.raw = dialogScreen('Q?', ['a', 'b', 'c', 'd', 'e', 'f']);
      expect(labels(await frameAfterRead(answers))).toEqual(['1 a', '2 b', '3 c', '4 d', '5 e']);
    });

    it('на экране поле ввода, а не диалог — пусто', async () => {
      const { answers, world } = withSession({ state: 'question' });
      world.box = '';
      expect(labels(await frameAfterRead(answers))).toEqual(BLANK);
    });

    it('экран не прочитан — пусто, в журнале один раз', async () => {
      const { answers, world, logs } = withSession({ state: 'question' });
      world.textFails = { ok: false, reason: 'нет ответа' };
      expect(labels(await frameAfterRead(answers))).toEqual(BLANK);
      world.time += 2000;
      await frameAfterRead(answers);
      expect(logs.filter((l) => /экран диалога не прочитан/.test(l))).toHaveLength(1);
    });

    it('ушла из «ждёт человека» — кеш сброшен: пункты прошлого диалога не возвращаются', async () => {
      const { answers, world } = withSession({ state: 'question' });
      world.raw = dialogScreen();
      expect(labels(await frameAfterRead(answers))).toEqual(['1 Yes', '2 Yes, and always allow', '3 No', '', '']);
      world.sessions.demo = idle({ state: 'active' });
      expect(labels(answers.frame())).toEqual(BLANK);
      world.sessions.demo = idle({ state: 'question' });
      world.raw = dialogScreen('Other?', ['x', 'y']);
      expect(labels(answers.frame())).toEqual(BLANK);
      expect(labels(await frameAfterRead(answers))).toEqual(['1 x', '2 y', '', '', '']);
    });

    it('другое окно — кеш сброшен', async () => {
      const { answers, world } = withSession({ state: 'question' });
      world.sessions.other = session('sess-other', 'other', { state: 'question', choices: null });
      world.raw = dialogScreen();
      await frameAfterRead(answers);
      world.active = 20;
      expect(labels(answers.frame())).toEqual(BLANK);
    });

    it('чтение, начатое до сброса, не возвращает старые пункты', async () => {
      const { answers, world } = withSession({ state: 'question' });
      world.raw = dialogScreen();
      answers.frame(); // чтение пошло
      world.sessions.demo = idle({ state: 'active' });
      answers.frame(); // сброс, пока чтение висит
      await new Promise((resolve) => setImmediate(resolve));
      world.sessions.demo = idle({ state: 'question' });
      expect(labels(answers.frame())).toEqual(BLANK);
    });

    it('нажатие печатает цифру без вставки и без Enter, в журнале пункт и диалог', async () => {
      const { answers, world, sends, logs, pressNow } = withSession({ state: 'question' });
      world.raw = dialogScreen();
      await frameAfterRead(answers);
      const { accepted, outcome } = await pressNow(2);
      expect(accepted.status).toBe(200);
      expect(outcome).toEqual(SENT);
      expect(sends()).toEqual([['send', 42, 0, '2', { paste: false }]]);
      expect(logs.some((l) => l.includes('streamdock: диалог, сессия sess-demo, клавиша 2, пункт 2 "Yes, and always allow" диалога "Do you want to proceed?" ("Bash command / touch x / Do you want to proceed?"): отправлено'))).toBe(true);
    });

    it('после нажатия пункты пустые, пока экран не перечитан', async () => {
      const { answers, world, pressNow } = withSession({ state: 'question' });
      world.raw = dialogScreen();
      await frameAfterRead(answers);
      world.raw = dialogScreen('Next?', ['p', 'q']);
      const { frame } = await pressNow(1);
      expect(labels(frame)).toEqual(BLANK);
      expect(labels(await frameAfterRead(answers))).toEqual(['1 p', '2 q', '', '', '']);
    });

    const cases = {
      'на экране уже другой вопрос': ({ world }) => { world.raw = dialogScreen('Other?'); },
      'тот же вопрос, но другая команда': ({ world }) => { world.raw = dialogScreen(undefined, undefined, { command: 'rm y' }); },
      'курсор ушёл на пункт с полем ввода': ({ world }) => {
        world.raw = dialogScreen(undefined, ['Yes', 'Yes, and always allow', 'Type something.'], { cursor: 2 });
      },
      'пункты на экране другие': ({ world }) => { world.raw = dialogScreen(undefined, ['Yes', 'No']); },
      'диалог закрыт, на экране поле': ({ world }) => { world.raw = undefined; world.box = ''; },
      'агент больше не ждёт': ({ world }) => { world.fresh = idle({ state: 'active' }); },
      'в окне другая сессия': ({ world }) => { world.fresh = idle({ state: 'question', sessionId: 'sess-new' }); },
      'активно другое окно': ({ world }) => { world.active = 20; },
    };

    it.each(Object.entries(cases))('отказ без печати: %s', async (_name, change) => {
      const ctx = withSession({ state: 'question' });
      ctx.world.raw = dialogScreen();
      const { version } = await frameAfterRead(ctx.answers);
      change(ctx);
      const { accepted, outcome } = await ctx.pressDone(1, version);
      expect(accepted.status).toBe(200);
      expect(outcome).toEqual(REFUSED);
      expect(ctx.sends()).toEqual([]);
    });

    it('второе нажатие, пока первое в очереди, — 409', async () => {
      const { answers, world } = withSession({ state: 'question' });
      world.raw = dialogScreen();
      const { version } = await frameAfterRead(answers);
      const first = await answers.press(1, version);
      expect(first.status).toBe(200);
      world.time += 1000;
      expect((await answers.press(2, first.body.version)).status).toBe(409);
    });

    it('неясная отправка цифры — unclear: по полю её не проверить', async () => {
      const { answers, world, pressNow } = withSession({ state: 'question' });
      world.raw = dialogScreen();
      await frameAfterRead(answers);
      world.send = () => ({ ok: false, unknown: true, reason: 'таймаут' });
      expect((await pressNow(1)).outcome).toEqual(UNCLEAR);
    });
  });

  describe('ответ с Enter', () => {
    const typing = (world) => (text) => {
      world.box = text === '\r' ? '' : `${world.box}${text}`;
      return { ok: true };
    };

    it.each([
      ['да', { freeQuestion: true }, 1],
      ['делай сам', { freeQuestion: true }, 2],
      ['continue', { apiError: true }, 1],
    ])('%s: текст вставкой, потом Enter без вставки', async (text, over, key) => {
      const { world, sends, logs, pressNow } = withSession(over);
      world.send = typing(world);
      const { outcome } = await pressNow(key);
      expect(outcome).toEqual(SENT);
      expect(sends()).toEqual([['send', 42, 0, text, { paste: true }], ['send', 42, 0, '\r', { paste: false }]]);
      expect(logs.some((l) => /ответ с Enter, сессия sess-demo.*отправлено с Enter/.test(l))).toBe(true);
    });

    it('Enter ждёт, пока текст появится в поле', async () => {
      const { world, sends, sleep, pressNow } = withSession({ freeQuestion: true });
      let reads = 0;
      world.send = (text) => {
        if (text === '\r') world.box = '';
        return { ok: true };
      };
      world.on.getText = () => {
        reads += 1;
        if (reads === 3) world.box = 'да';
      };
      expect((await pressNow(1)).outcome).toEqual(SENT);
      expect(sleep).toHaveBeenCalled();
      expect(sends().map(([, , , t]) => t)).toEqual(['да', '\r']);
    });

    it('поле не пустое — отказ без печати', async () => {
      const { world, sends, pressNow } = withSession({ freeQuestion: true });
      world.box = 'свой текст';
      expect((await pressNow(1)).outcome).toEqual(REFUSED);
      expect(sends()).toEqual([]);
    });

    it('текст так и не появился в поле — unclear, Enter не нажат', async () => {
      const { world, sends, pressNow } = withSession({ freeQuestion: true });
      world.send = () => ({ ok: true });
      expect((await pressNow(1)).outcome).toEqual(UNCLEAR);
      expect(sends().map(([, , , t]) => t)).toEqual(['да']);
    });

    it('в поле не только ответ — unclear, Enter не нажат', async () => {
      const { world, sends, pressNow } = withSession({ freeQuestion: true });
      world.send = (text) => {
        world.box = `чужое${text}`;
        return { ok: true };
      };
      expect((await pressNow(1)).outcome).toEqual(UNCLEAR);
      expect(sends()).toHaveLength(1);
    });

    it('окно сменилось после текста — unclear, Enter не нажат', async () => {
      const { world, sends, pressNow } = withSession({ freeQuestion: true });
      world.send = (text) => {
        world.box = text;
        world.active = 20;
        return { ok: true };
      };
      expect((await pressNow(1)).outcome).toEqual(UNCLEAR);
      expect(sends()).toHaveLength(1);
    });

    const cases = {
      'вопроса больше нет': ({ world }) => { world.fresh = idle(); },
      'агент начал работу': ({ world }) => { world.fresh = idle({ state: 'active', freeQuestion: true }); },
      'пришли вопросы с буквами': ({ world }) => { world.fresh = idle({ freeQuestion: true, choices: choices() }); },
      'вместо поля диалог': ({ world }) => { world.box = null; },
      'активно другое окно': ({ world }) => { world.active = 20; },
    };

    it.each(Object.entries(cases))('отказ без печати: %s', async (_name, change) => {
      const ctx = withSession({ freeQuestion: true });
      const { version } = ctx.answers.frame();
      change(ctx);
      const { outcome } = await ctx.pressDone(1, version);
      expect(outcome).toEqual(REFUSED);
      expect(ctx.sends()).toEqual([]);
    });

    it('второй ответ подряд — 409; клавиши пустые, пока агент не начал работу', async () => {
      const { answers, world, sends, settle } = withSession({ freeQuestion: true });
      world.send = typing(world);
      const first = await answers.press(1, answers.frame().version);
      expect(first.status).toBe(200);
      expect(labels(first.body)).toEqual(BLANK);
      await settle();
      world.time += 2000;
      expect((await answers.press(2, answers.frame().version)).status).toBe(409);
      world.time += 1000;
      expect(labels(answers.frame())).toEqual(['да', 'делай сам', 'log', 'close', 'brs']);
      expect(sends().map(([, , , t]) => t)).toEqual(['да', '\r']);
    });

    it('ответ после команды в очереди — 409', async () => {
      const { answers, world } = withSession({ freeQuestion: true });
      const first = await answers.press(3, answers.frame().version);
      expect(first.status).toBe(200);
      world.time += 10;
      expect((await answers.press(1, first.body.version)).status).toBe(409);
    });

    it('отказ возвращает клавиши сразу, без ожидания срока', async () => {
      const { answers, world, pressNow } = withSession({ freeQuestion: true });
      world.box = 'набрано';
      expect((await pressNow(1)).outcome).toEqual(REFUSED);
      expect(labels(answers.frame())).toEqual(['да', 'делай сам', 'log', 'close', 'brs']);
    });
  });
});

describe('блок кода: копир. и compact → (этап 3)', () => {
  const cmd = (label, text, learned) => ({ label, text, ...(learned ? { learned: true } : {}) });
  const CMDS = [cmd('log', '/worklog'), cmd('close', '/close-task'), cmd('s2t', '/sess2task'), cmd('tdd', '/tdd', true), cmd('compact', '/compact')];
  const BLOCK = 'Продолжи задачу:\n- шаг «один»\n- шаг два';
  const idle = (over = {}) => session('sess-demo', 'demo', {
    state: 'review', choices: null, commands: CMDS, codeBlock: { lang: 'md', text: BLOCK }, afterSddCompact: false, ...over,
  });
  const withSession = (over) => {
    const ctx = setup();
    ctx.world.sessions.demo = idle(over);
    return ctx;
  };
  const typing = (world) => (text) => {
    world.box = text === '\r' ? '' : `${world.box}${text}`;
    return { ok: true };
  };

  describe('кадр', () => {
    it('копир. — на месте последнего выученного', () => {
      const { answers } = withSession();
      expect(labels(answers.frame())).toEqual(['log', 'close', 's2t', 'копир.', 'compact']);
    });

    it('выученных нет — на свободной клавише 5', () => {
      const { answers } = withSession({ commands: CMDS.slice(0, 3) });
      expect(labels(answers.frame())).toEqual(['log', 'close', 's2t', '', 'копир.']);
    });

    it('выученных нет, ряд полный — заменяет клавишу 5', () => {
      const full = [...CMDS.slice(0, 3), cmd('brs', '/brs'), cmd('head', '/head')];
      const { answers } = withSession({ commands: full });
      expect(labels(answers.frame())).toEqual(['log', 'close', 's2t', 'brs', 'копир.']);
    });

    it('свободный вопрос — да, делай сам и копир.', () => {
      const { answers } = withSession({ freeQuestion: true, commands: [cmd('log', '/worklog')] });
      expect(labels(answers.frame())).toEqual(['да', 'делай сам', 'log', '', 'копир.']);
    });

    it('после /sdd-compact — compact → вместо копир.', () => {
      const { answers } = withSession({ afterSddCompact: true });
      expect(labels(answers.frame())).toEqual(['log', 'close', 's2t', 'compact →', 'compact']);
    });

    it('блок с управляющим символом — compact → нет, копир. есть', () => {
      const { answers } = withSession({ afterSddCompact: true, codeBlock: { lang: '', text: 'a\u001b[201~b' } });
      expect(labels(answers.frame())[3]).toBe('копир.');
    });

    it('нет блока, ошибка API, работа — клавиши блока нет', () => {
      for (const over of [{ codeBlock: null }, { apiError: true }, { state: 'active' }]) {
        const { answers } = withSession(over);
        expect(labels(answers.frame()), JSON.stringify(over)).not.toContain('копир.');
      }
    });

    it('чистая сессия с блоком — копир. есть (ход head от ребёнка после сжатия)', () => {
      const { answers } = withSession({ fresh: true, commands: [cmd('brs', '/brs', true)] });
      expect(labels(answers.frame())).toEqual(['копир.', '', '', '', '']);
    });

    it('вопросы с буквами — копир. на свободной клавише 5, и на шаге Enter', async () => {
      const { answers, world, pressNow } = withSession({ choices: choices('c1', [Q(1, 'ab')]) });
      world.send = typing(world);
      expect(labels(answers.frame())).toEqual(['1a', '1b', '', '', 'копир.']);
      expect((await pressNow(1)).outcome).toEqual(SENT);
      world.time += 1000;
      expect(labels(answers.frame())).toEqual(['Enter', '', '', '', 'копир.']);
    });

    it('вопрос с пятью вариантами — клавиша 5 его, копир. нет', () => {
      const { answers } = withSession({ choices: choices('c1', [Q(1, 'abcde')]) });
      expect(labels(answers.frame())).toEqual(['1a', '1b', '1c', '1d', '1e']);
    });

    it('копир. в ряду вопросов работает и не сдвигает шаг', async () => {
      const { answers, world, calls, pressNow } = withSession({ choices: choices('c1', [Q(1, 'ab')]) });
      expect((await pressNow(5)).outcome).toEqual(SENT);
      expect(calls.filter(([n]) => n === 'copy')).toEqual([['copy', BLOCK]]);
      world.time += 1000;
      expect(labels(answers.frame())).toEqual(['1a', '1b', '', '', 'копир.']);
    });

    it('текст блока в кадр не попадает', () => {
      const { answers } = withSession({ afterSddCompact: true });
      expect(JSON.stringify(answers.frame())).not.toContain('шаг');
    });
  });

  describe('копир.', () => {
    it('блок в буфер, в терминал ничего', async () => {
      const { world, calls, sends, logs, pressNow } = withSession();
      const { outcome } = await pressNow(4);
      expect(outcome).toEqual(SENT);
      expect(calls.filter(([n]) => n === 'copy')).toEqual([['copy', BLOCK]]);
      expect(sends()).toEqual([]);
      expect(world.box).toBe('');
      expect(logs.some((l) => l.includes('копир., сессия sess-demo: блок') && !l.includes('шаг'))).toBe(true);
    });

    it('блок сменился с показа — отказ, буфер не тронут', async () => {
      const ctx = withSession();
      const { version } = ctx.answers.frame();
      ctx.world.fresh = idle({ codeBlock: { lang: '', text: 'другой' } });
      const { outcome } = await ctx.pressDone(4, version);
      expect(outcome).toEqual(REFUSED);
      expect(ctx.calls.filter(([n]) => n === 'copy')).toEqual([]);
    });

    it('буфер не записан — refused', async () => {
      const { world, pressNow } = withSession();
      world.copy = () => ({ ok: false, reason: 'занят' });
      expect((await pressNow(4)).outcome).toEqual({ result: 'refused', reason: 'буфер обмена не записан' });
    });

    it('одна версия — одно нажатие', async () => {
      const { answers, world, input } = withSession();
      const { version } = answers.frame();
      expect((await answers.press(4, version)).status).toBe(200);
      world.time += 1000;
      expect((await answers.press(4, version)).status).toBe(409);
      await answers.result(version);
      expect(input.copy).toHaveBeenCalledTimes(1);
    });
  });

  describe('compact →', () => {
    it('/compact вставкой, Enter, сразу текст блока вставкой и Enter', async () => {
      const { world, sends, logs, pressNow, calls } = withSession({ afterSddCompact: true });
      world.send = typing(world);
      const { outcome } = await pressNow(4);
      expect(outcome).toEqual(SENT);
      expect(sends()).toEqual([
        ['send', 42, 0, '/compact\n', { paste: true }], ['send', 42, 0, '\r', { paste: false }],
        ['send', 42, 0, BLOCK, { paste: true }], ['send', 42, 0, '\r', { paste: false }],
      ]);
      expect(calls.filter(([n]) => n === 'copy')).toEqual([]);
      expect(logs.some((l) => /compact →, сессия sess-demo.*отправлено: \/compact и промпт/.test(l))).toBe(true);
      expect(logs.some((l) => l.includes('шаг'))).toBe(false);
    });

    it('вторая половина не смотрит на поле и состояние: сессия уже сжимается', async () => {
      const { world, sends, pressNow } = withSession({ afterSddCompact: true });
      world.send = (text) => {
        if (text === '\r' && world.box === '/compact\n') {
          world.box = null; // экран сжатия
          world.fresh = idle({ state: 'active', afterSddCompact: true });
        } else if (text !== '\r') world.box = world.box === null ? null : `${world.box}${text}`;
        return { ok: true };
      };
      expect((await pressNow(4)).outcome).toEqual(SENT);
      expect(sends()).toHaveLength(4);
    });

    it('поле не пустое — отказ без печати, клавиша остаётся', async () => {
      const { answers, world, sends, pressNow } = withSession({ afterSddCompact: true });
      world.box = 'набрано';
      expect((await pressNow(4)).outcome).toEqual(REFUSED);
      expect(sends()).toEqual([]);
      expect(labels(answers.frame())[3]).toBe('compact →');
    });

    it('после отправки тот же блок не отправляется: на клавише копир.', async () => {
      const { answers, world, sends, pressNow } = withSession({ afterSddCompact: true });
      world.send = typing(world);
      expect((await pressNow(4)).outcome).toEqual(SENT);
      world.time += 5000;
      // Хук вернул прежнее состояние с тем же блоком (precompact и т.п.).
      expect(labels(answers.frame())[3]).toBe('копир.');
      expect(sends()).toHaveLength(4);
    });

    it('новый блок после /sdd-compact — снова compact →', async () => {
      const { answers, world, pressNow } = withSession({ afterSddCompact: true });
      world.send = typing(world);
      await pressNow(4);
      world.time += 5000;
      world.sessions.demo = idle({ afterSddCompact: true, codeBlock: { lang: 'md', text: 'новый промпт' } });
      expect(labels(answers.frame())[3]).toBe('compact →');
    });

    it('окно сменилось перед вставкой промпта — unclear, блок в буфер', async () => {
      const { world, sends, calls, pressNow } = withSession({ afterSddCompact: true });
      world.send = (text) => {
        typing(world)(text);
        if (text === '\r') world.active = 20;
        return { ok: true };
      };
      const { outcome } = await pressNow(4);
      expect(outcome).toEqual({ result: 'unclear', reason: '/compact нажат, промпт нет: блок в буфере обмена' });
      expect(sends().map(([, , , t]) => t)).toEqual(['/compact\n', '\r']);
      expect(calls.filter(([n]) => n === 'copy')).toEqual([['copy', BLOCK]]);
    });

    it('Enter не отправил /compact — блок не дописывается к нему: unclear, блок в буфер', async () => {
      const { world, sends, calls, pressNow } = withSession({ afterSddCompact: true });
      world.send = (text) => {
        if (text !== '\r') world.box = `${world.box}${text}`;
        return { ok: true };
      };
      const { outcome } = await pressNow(4);
      expect(outcome.result).toBe('unclear');
      expect(sends().map(([, , , t]) => t)).toEqual(['/compact\n', '\r']);
      expect(calls.filter(([n]) => n === 'copy')).toEqual([['copy', BLOCK]]);
    });

    it('блок сменился к печати — отказ без печати', async () => {
      const ctx = withSession({ afterSddCompact: true });
      const { version } = ctx.answers.frame();
      ctx.world.fresh = idle({ afterSddCompact: true, codeBlock: { lang: '', text: 'другой' } });
      expect((await ctx.pressDone(4, version)).outcome).toEqual(REFUSED);
      expect(ctx.sends()).toEqual([]);
    });

    it('второе нажатие, пока первое в очереди, — 409', async () => {
      const { answers, world } = withSession({ afterSddCompact: true });
      const { version } = answers.frame();
      const first = await answers.press(4, version);
      expect(first.status).toBe(200);
      world.time += 600;
      expect((await answers.press(4, first.body.version)).status).toBe(409);
    });
  });
});

describe('удержание ответа → диктовка (этап 3)', () => {
  const typing = (world) => (text) => {
    world.box = text === '\r' ? '' : `${world.box}${text}`;
    return { ok: true };
  };
  const CTRL_SPACE = { mods: [0x11], key: 0x20 };
  const keysOf = (calls) => calls.filter(([n]) => n === 'keys');
  /** Удержать клавишу: нажатие с hold и конец печати. */
  const hold = async (ctx, key) => {
    ctx.world.time += 1000;
    const { version } = ctx.answers.frame();
    const accepted = await ctx.answers.press(key, version, { hold: true });
    ctx.flush();
    return { accepted, outcome: accepted.status === 200 ? await ctx.outcomeOf(version) : null };
  };

  it('ответ вставкой, затем Ctrl+Space в окно этой сессии', async () => {
    const ctx = setup();
    ctx.world.send = typing(ctx.world);
    const { outcome } = await hold(ctx, 1);
    expect(outcome).toEqual(SENT);
    expect(ctx.sends()).toEqual([['send', 42, 0, '1a ', { paste: true }]]);
    expect(keysOf(ctx.calls)).toEqual([['keys', CTRL_SPACE, 10]]);
    expect(ctx.logs.some((l) => l.includes('диктовка: ctrl+space нажата'))).toBe(true);
  });

  it('короткое нажатие — без диктовки', async () => {
    const ctx = setup();
    ctx.world.send = typing(ctx.world);
    expect((await ctx.pressNow(1)).outcome).toEqual(SENT);
    expect(keysOf(ctx.calls)).toEqual([]);
  });

  it('комбинация из конфига', async () => {
    const ctx = setup();
    ctx.world.send = typing(ctx.world);
    ctx.winMan.getClaudeWtConfig = () => ({ dockDictation: 'win+h' });
    await hold(ctx, 2);
    expect(keysOf(ctx.calls)).toEqual([['keys', { mods: [0x5b], key: 0x48 }, 10]]);
  });

  it.each([
    ['пусто в конфиге', ''],
    ['непонятная комбинация', 'hyper+q'],
  ])('%s — ответ ушёл, диктовки нет', async (_name, value) => {
    const ctx = setup();
    ctx.world.send = typing(ctx.world);
    ctx.winMan.getClaudeWtConfig = () => ({ dockDictation: value });
    expect((await hold(ctx, 1)).outcome).toEqual(SENT);
    expect(keysOf(ctx.calls)).toEqual([]);
    expect(ctx.logs.some((l) => l.startsWith('warn:') && l.includes('диктов'))).toBe(true);
  });

  it('ответ не лёг в поле — диктовки нет, результат sent', async () => {
    const ctx = setup();
    ctx.world.send = () => ({ ok: true });
    expect((await hold(ctx, 1)).outcome).toEqual(SENT);
    expect(keysOf(ctx.calls)).toEqual([]);
    expect(ctx.logs.some((l) => l.includes('диктовка не включена — ответа не видно в поле'))).toBe(true);
  });

  it('окно сменилось после ответа — комбинация не уходит', async () => {
    const ctx = setup();
    ctx.world.send = (text) => {
      typing(ctx.world)(text);
      ctx.world.active = 20;
      return { ok: true };
    };
    expect((await hold(ctx, 1)).outcome).toEqual(SENT);
    expect(keysOf(ctx.calls)).toEqual([]);
  });

  it('PowerShell увидел другое переднее окно — в журнале, результат sent', async () => {
    const ctx = setup();
    ctx.world.send = typing(ctx.world);
    ctx.world.keys = () => ({ ok: false, foreground: false, reason: 'переднее окно сменилось' });
    expect((await hold(ctx, 1)).outcome).toEqual(SENT);
    expect(ctx.logs.some((l) => l.includes('диктовка не включена — активно другое окно'))).toBe(true);
  });

  it('удержание Enter — обычное нажатие', async () => {
    const ctx = setup();
    ctx.world.send = typing(ctx.world);
    await ctx.pressNow(1);
    await ctx.pressNow(2);
    const enterKey = ctx.answers.frame().keys.findIndex((k) => k.svg.includes('>Enter<')) + 1;
    expect(enterKey).toBeGreaterThan(0);
    expect((await hold(ctx, enterKey)).outcome).toEqual(SENT);
    expect(ctx.sends().map(([, , , t]) => t).at(-1)).toBe('\r');
    expect(keysOf(ctx.calls)).toEqual([]);
  });
});

describe('удержание команды → отправка с Enter', () => {
  const typing = (world) => (text) => {
    world.box = text === '\r' ? '' : `${world.box}${text}`;
    return { ok: true };
  };
  const keysOf = (calls) => calls.filter(([n]) => n === 'keys');
  const withCommands = () => {
    const ctx = setup();
    ctx.world.sessions.demo = session('sess-demo', 'demo', {
      choices: null, commands: [{ label: 'log', text: '/worklog' }, { label: 'close', text: '/close-task' }],
    });
    ctx.world.send = typing(ctx.world);
    return ctx;
  };
  const hold = async (ctx, key) => {
    ctx.world.time += 1000;
    const { version } = ctx.answers.frame();
    const accepted = await ctx.answers.press(key, version, { hold: true });
    ctx.flush();
    return { accepted, outcome: accepted.status === 200 ? await ctx.outcomeOf(version) : null };
  };

  it('команда вставкой, когда легла в поле — Enter без вставки', async () => {
    const ctx = withCommands();
    expect((await hold(ctx, 1)).outcome).toEqual(SENT);
    expect(ctx.sends()).toEqual([['send', 42, 0, '/worklog\n', { paste: true }], ['send', 42, 0, '\r', { paste: false }]]);
    expect(ctx.logs.some((l) => /команда с Enter, сессия sess-demo.*отправлено с Enter/.test(l))).toBe(true);
    expect(keysOf(ctx.calls)).toEqual([]);
  });

  it('короткое нажатие команды — без Enter', async () => {
    const ctx = withCommands();
    expect((await ctx.pressNow(1)).outcome).toEqual(SENT);
    expect(ctx.sends().map(([, , , t]) => t)).toEqual(['/worklog\n']);
  });

  it('короткое после удержания по тому же кадру — без Enter', async () => {
    const ctx = withCommands();
    expect((await hold(ctx, 1)).outcome).toEqual(SENT);
    ctx.world.time += 5000;
    expect((await ctx.pressNow(2)).outcome).toEqual(SENT);
    expect(ctx.sends().map(([, , , t]) => t)).toEqual(['/worklog\n', '\r', '/close-task\n']);
  });

  it('поле не пустое — отказ, ничего не вставлено', async () => {
    const ctx = withCommands();
    ctx.world.box = 'свой текст';
    expect((await hold(ctx, 1)).outcome).toEqual(REFUSED);
    expect(ctx.sends()).toEqual([]);
  });

  it('команда не легла в поле — unclear, Enter не нажат', async () => {
    const ctx = withCommands();
    ctx.world.send = () => ({ ok: true });
    expect((await hold(ctx, 1)).outcome).toEqual(UNCLEAR);
    expect(ctx.sends().map(([, , , t]) => t)).toEqual(['/worklog\n']);
  });

  it('пока в очереди другое нажатие — 409', async () => {
    const ctx = withCommands();
    ctx.world.time += 1000;
    const first = await ctx.answers.press(1, ctx.answers.frame().version);
    expect(first.status).toBe(200);
    ctx.world.time += 600;
    expect((await ctx.answers.press(2, first.body.version, { hold: true })).status).toBe(409);
  });

  it('после отправки клавиши пустые, пока не выйдет срок', async () => {
    const ctx = withCommands();
    expect((await hold(ctx, 1)).outcome).toEqual(SENT);
    expect(ctx.answers.frame().keys.slice(0, 5).every((k) => !k.svg.includes('<text'))).toBe(true);
  });

  it('отказ — клавиши команд сразу возвращаются', async () => {
    const ctx = withCommands();
    ctx.world.box = 'свой текст';
    expect((await hold(ctx, 1)).outcome).toEqual(REFUSED);
    expect(ctx.answers.frame().keys.some((k) => k.svg.includes('>log<'))).toBe(true);
  });
});

describe('экран скиллов: «...» в режиме ответов (решение Стаса 04.12)', () => {
  const SKILLS = [
    { label: 'log', text: '/worklog' },
    { label: 'brs', text: '/brainstorming' },
    { label: 'x', text: '/x-skill', learned: true },
  ];
  const ANSWERS = ['1a', '1b', '', '', ''];
  /** Сессия demo с вопросами и скиллами; поле печатает то, что ушло. */
  const withSkills = (over = {}, opts) => {
    const ctx = setup(opts);
    Object.assign(ctx.world.sessions.demo, { commands: SKILLS, ...over });
    ctx.world.send = (text) => {
      ctx.world.box = text === '\r' ? '' : `${ctx.world.box}${text}`;
      return { ok: true };
    };
    return ctx;
  };
  /** Открыть экран скиллов и выждать паузу перехода. */
  const open = (ctx) => {
    const { body } = ctx.answers.more();
    ctx.world.time += 1000;
    return body;
  };
  const sentTexts = (ctx) => ctx.sends().map(([, , , text]) => text);

  describe('открыть и закрыть', () => {
    it('«...» при вопросах — скиллы сессии по порядку, mode menu, новая версия', () => {
      const { answers } = withSkills();
      const before = answers.frame();
      expect(labels(before)).toEqual(ANSWERS);
      const { status, body } = answers.more();
      expect(status).toBe(200);
      expect(body.mode).toBe('menu');
      expect(body.version).not.toBe(before.version);
      expect(labels(body)).toEqual(['log', 'brs', 'x', '', '']);
      expect(answers.frame()).toEqual(body);
    });

    it('скиллов нет — пустой экран скиллов, а не меню', () => {
      const { answers } = withSkills({ commands: [] });
      const { body } = answers.more();
      expect(body.mode).toBe('menu');
      expect(labels(body)).toEqual(BLANK);
    });

    it('второе «...» — снова ответы на том же шаге, без mode, новая версия', async () => {
      const ctx = withSkills();
      expect((await ctx.pressNow(1)).outcome).toEqual(SENT);
      const shown = open(ctx);
      const { status, body } = ctx.answers.more();
      expect(status).toBe(200);
      expect(body.mode).toBeUndefined();
      expect(body.version).not.toBe(shown.version);
      expect(labels(body)).toEqual(['2a', '2b', '2c', '', '']);
    });

    it('цикл: ответы → скиллы → ответы → скиллы; меню при вопросах не открывается', () => {
      const { answers } = withSkills();
      expect(labels(answers.more().body)[0]).toBe('log');
      expect(labels(answers.more().body)).toEqual(ANSWERS);
      expect(labels(answers.more().body)[0]).toBe('log');
    });

    it('dockMenu.timeoutMs без нажатий — ответы, долгий опрос разбужен', () => {
      const ctx = withSkills();
      const shown = ctx.answers.more().body;
      ctx.tick(9_999);
      expect(ctx.answers.frame().version).toBe(shown.version);
      ctx.tick(1);
      const back = ctx.answers.frame();
      expect(back.mode).toBeUndefined();
      expect(labels(back)).toEqual(ANSWERS);
      expect(ctx.onChange).toHaveBeenCalledOnce();
    });

    it('таймер прошлого экрана не закрывает новый', () => {
      const ctx = withSkills();
      ctx.answers.more();
      ctx.tick(6_000);
      ctx.answers.more();
      ctx.answers.more();
      ctx.tick(5_000);
      expect(ctx.answers.frame().mode).toBe('menu');
      expect(labels(ctx.answers.frame())[0]).toBe('log');
    });

    it('без вопросов «...» — прежнее меню', () => {
      const { answers } = withSkills({ choices: null });
      const { body } = answers.more();
      expect(body.mode).toBe('menu');
      expect(labels(body)[0]).toBe('terminal');
    });

    it('вопросы есть, но агент работает — экран скиллов хода, не меню', () => {
      const { answers } = withSkills({ state: 'active' });
      const { body } = answers.more();
      expect(body.mode).toBe('menu');
      expect(labels(body)).toEqual(['log', 'brs', 'x', '', '']);
    });

    it('долгое нажатие слота при вопросах — меню и заменяет открытый экран скиллов', () => {
      const dock = { resolveAt: vi.fn(() => ({ id: 'sess-demo' })) };
      const { answers } = withSkills({}, { dock });
      expect(labels(answers.more().body)[0]).toBe('log');
      const { body } = answers.more({ slot: 1, version: 's1' });
      expect(body.mode).toBe('menu');
      expect(labels(body)[0]).toBe('terminal');
    });
  });

  describe('нажатие скилла', () => {
    it('короткое — вставка без Enter, кадр снова ответы на том же шаге', async () => {
      const ctx = withSkills();
      const shown = open(ctx);
      const res = await ctx.answers.press(2, shown.version);
      expect(res.status).toBe(200);
      expect(res.body.mode).toBeUndefined();
      expect(labels(res.body)).toEqual(ANSWERS);
      expect(await ctx.finish([shown.version])).toEqual([SENT]);
      expect(ctx.sends()).toEqual([['send', 42, 0, '/brainstorming\n', { paste: true }]]);
      expect(labels(ctx.answers.frame())).toEqual(ANSWERS);
    });

    it('в паузе перехода — 409, ничего не печатается', async () => {
      const ctx = withSkills();
      const shown = ctx.answers.more().body;
      expect((await ctx.answers.press(1, shown.version)).status).toBe(409);
      ctx.flush();
      expect(ctx.sends()).toEqual([]);
    });

    it('по версии ответов при открытом экране — 409', async () => {
      const ctx = withSkills();
      const main = ctx.answers.frame();
      open(ctx);
      expect((await ctx.answers.press(1, main.version)).status).toBe(409);
    });

    it('скилл в очереди не сдвигает шаг: следом ответ на тот же вопрос, потом следующий', async () => {
      const ctx = withSkills();
      const shown = open(ctx);
      const skill = await ctx.answers.press(1, shown.version);
      expect(labels(skill.body)).toEqual(ANSWERS);
      ctx.world.time += 600;
      const answer = await ctx.answers.press(2, skill.body.version);
      expect(answer.status).toBe(200);
      expect(labels(answer.body)).toEqual(['2a', '2b', '2c', '', '']);
      expect(await ctx.finish([shown.version, skill.body.version])).toEqual([SENT, SENT]);
      expect(sentTexts(ctx)).toEqual(['/worklog\n', '1b ']);
      expect(labels(ctx.answers.frame())).toEqual(['2a', '2b', '2c', '', '']);
    });

    it('скилл между ответами не сдвигает и место Enter', async () => {
      const ctx = withSkills({ choices: choices('c1', [Q(1, 'abc')]) });
      expect((await ctx.pressNow(3)).outcome).toEqual(SENT);
      expect(labels(ctx.answers.frame())).toEqual(['', '', 'Enter', '', '']);
      const shown = open(ctx);
      const skill = await ctx.answers.press(1, shown.version);
      expect(labels(skill.body)).toEqual(['', '', 'Enter', '', '']);
    });

    it('1a → скилл → Enter подряд, из очереди: Enter ждёт и скилл в поле и уходит', async () => {
      const ctx = withSkills({ choices: choices('c1', [Q(1, 'ab')]) });
      const first = ctx.answers.frame();
      expect((await ctx.answers.press(1, first.version)).status).toBe(200);
      ctx.world.time += 100;
      const shown = ctx.answers.more().body;
      ctx.world.time += 600;
      const skill = await ctx.answers.press(1, shown.version);
      expect(skill.status).toBe(200);
      ctx.world.time += 600;
      expect(labels(skill.body)).toEqual(['Enter', '', '', '', '']);
      const enter = await ctx.answers.press(1, skill.body.version);
      expect(enter.status).toBe(200);
      expect(await ctx.finish([first.version, shown.version, skill.body.version])).toEqual([SENT, SENT, SENT]);
      expect(sentTexts(ctx)).toEqual(['1a ', '/worklog\n', '\r']);
    });

    it('1a → скилл → Enter по одному: Enter сразу после скилла тоже доходит', async () => {
      const ctx = withSkills({ choices: choices('c1', [Q(1, 'ab')]) });
      expect((await ctx.pressNow(1)).outcome).toEqual(SENT);
      const shown = open(ctx);
      const skill = await ctx.answers.press(1, shown.version);
      expect(await ctx.finish([shown.version])).toEqual([SENT]);
      ctx.world.time += 600;
      const { outcome } = await ctx.pressDone(1);
      expect(outcome).toEqual(SENT);
      expect(sentTexts(ctx)).toEqual(['1a ', '/worklog\n', '\r']);
      expect(skill.status).toBe(200);
    });

    it('удержание — вставка в пустое поле и Enter; после отправки ответы не нажимаются', async () => {
      const ctx = withSkills();
      const shown = open(ctx);
      const res = await ctx.answers.press(2, shown.version, { hold: true });
      expect(res.status).toBe(200);
      expect(await ctx.finish([shown.version])).toEqual([SENT]);
      expect(ctx.sends()).toEqual([
        ['send', 42, 0, '/brainstorming\n', { paste: true }],
        ['send', 42, 0, '\r', { paste: false }],
      ]);
      expect(labels(ctx.answers.frame())).toEqual(BLANK);
    });

    it('удержание при непустом поле — отказ, ничего не отправлено, ответы вернулись', async () => {
      const ctx = withSkills();
      ctx.world.box = '1a ';
      const shown = open(ctx);
      await ctx.answers.press(1, shown.version, { hold: true });
      expect(await ctx.finish([shown.version])).toEqual([REFUSED]);
      expect(ctx.sends()).toEqual([]);
      expect(labels(ctx.answers.frame())).toEqual(ANSWERS);
    });

    it('пришёл новый ответ агента при открытом экране — нажатие отклонено, в чужой ответ ничего', async () => {
      const ctx = withSkills();
      const shown = open(ctx);
      ctx.world.sessions.demo.choices = choices('c2');
      expect((await ctx.answers.press(1, shown.version)).status).toBe(200);
      expect(await ctx.finish([shown.version])).toEqual([{ result: 'refused', reason: 'пришёл новый ответ' }]);
      expect(ctx.sends()).toEqual([]);
    });

    it('скилл сместился в списке — отказ', async () => {
      const ctx = withSkills();
      const shown = open(ctx);
      ctx.world.sessions.demo.commands = SKILLS.slice(1);
      expect((await ctx.answers.press(1, shown.version)).status).toBe(200);
      expect(await ctx.finish([shown.version])).toEqual([{ result: 'refused', reason: 'список скиллов изменился' }]);
      expect(ctx.sends()).toEqual([]);
    });

    it('активно другое окно — отказ', async () => {
      const ctx = withSkills();
      const shown = open(ctx);
      ctx.world.active = 20;
      expect((await ctx.answers.press(1, shown.version)).status).toBe(200);
      expect(await ctx.finish([shown.version])).toEqual([{ result: 'refused', reason: 'активно другое окно' }]);
      expect(ctx.sends()).toEqual([]);
    });
  });
});

describe('экран скиллов во время хода: «...» у работающей сессии (Стас 04.12)', () => {
  const SKILLS = [
    { label: 'log', text: '/worklog' },
    { label: 'brs', text: '/brainstorming' },
    { label: 'x', text: '/x-skill', learned: true },
  ];
  /** Сессия demo в работе (`active`, вопросов нет) со скиллами; поле печатает то, что ушло. */
  const busy = (over = {}, opts) => {
    const ctx = setup(opts);
    Object.assign(ctx.world.sessions.demo, { state: 'active', choices: null, commands: SKILLS, ...over });
    ctx.world.send = (text) => {
      ctx.world.box = text === '\r' ? '' : `${ctx.world.box}${text}`;
      return { ok: true };
    };
    return ctx;
  };
  /** Открыть экран скиллов и выждать паузу перехода. */
  const open = (ctx) => {
    const { body } = ctx.answers.more();
    ctx.world.time += 1000;
    return body;
  };
  const refused = (reason) => [{ result: 'refused', reason }];

  describe('открыть и закрыть', () => {
    it('«...» во время хода — скиллы ряда «сделано» по порядку, mode menu, новая версия', () => {
      const { answers, logs } = busy();
      const before = answers.frame();
      expect(labels(before)).toEqual(BLANK);
      const { status, body } = answers.more();
      expect(status).toBe(200);
      expect(body.mode).toBe('menu');
      expect(body.version).not.toBe(before.version);
      expect(labels(body)).toEqual(['log', 'brs', 'x', '', '']);
      expect(answers.frame()).toEqual(body);
      expect(logs).toContain('info: streamdock: экран скиллов открыт во время хода, сессия sess-demo');
    });

    it('скиллов нет — пустой экран скиллов, а не меню', () => {
      const { answers } = busy({ commands: [] });
      const { body } = answers.more();
      expect(body.mode).toBe('menu');
      expect(labels(body)).toEqual(BLANK);
    });

    it('второе «...» — снова ряд хода, без mode, новая версия', () => {
      const ctx = busy();
      const shown = open(ctx);
      const { status, body } = ctx.answers.more();
      expect(status).toBe(200);
      expect(body.mode).toBeUndefined();
      expect(body.version).not.toBe(shown.version);
      expect(labels(body)).toEqual(BLANK);
    });

    it('цикл: ряд хода → скиллы → ряд хода → скиллы; меню во время хода не открывается', () => {
      const { answers } = busy();
      expect(labels(answers.more().body)[0]).toBe('log');
      expect(labels(answers.more().body)).toEqual(BLANK);
      expect(labels(answers.more().body)[0]).toBe('log');
    });

    it('dockMenu.timeoutMs без нажатий — ряд хода, долгий опрос разбужен', () => {
      const ctx = busy();
      const shown = ctx.answers.more().body;
      ctx.tick(9_999);
      expect(ctx.answers.frame().version).toBe(shown.version);
      ctx.tick(1);
      const back = ctx.answers.frame();
      expect(back.mode).toBeUndefined();
      expect(labels(back)).toEqual(BLANK);
      expect(ctx.onChange).toHaveBeenCalledOnce();
    });

    it('долгое нажатие слота во время хода — меню, заменяет открытый экран скиллов', () => {
      const dock = { resolveAt: vi.fn(() => ({ id: 'sess-demo' })) };
      const { answers } = busy({}, { dock });
      expect(labels(answers.more().body)[0]).toBe('log');
      const { body } = answers.more({ slot: 1, version: 's1' });
      expect(body.mode).toBe('menu');
      expect(labels(body)[0]).toBe('terminal');
    });

    it('диалог во время хода (AskUserQuestion) — меню, не скиллы', () => {
      const { answers } = busy({ question: 'Какой цвет?' });
      expect(labels(answers.more().body)[0]).toBe('terminal');
    });

    it('ход закончен, вопросов нет — прежнее меню', () => {
      const { answers } = busy({ state: 'review' });
      expect(labels(answers.more().body)[0]).toBe('terminal');
    });
  });

  describe('нажатие скилла', () => {
    it('короткое — вставка без Enter, кадр снова ряд хода', async () => {
      const ctx = busy();
      const shown = open(ctx);
      const res = await ctx.answers.press(2, shown.version);
      expect(res.status).toBe(200);
      expect(res.body.mode).toBeUndefined();
      expect(labels(res.body)).toEqual(BLANK);
      expect(await ctx.finish([shown.version])).toEqual([SENT]);
      expect(ctx.sends()).toEqual([['send', 42, 0, '/brainstorming\n', { paste: true }]]);
      // Скилл в очереди и после неё — тот же кадр хода: версия не меняется.
      expect(ctx.answers.frame().version).toBe(res.body.version);
      expect(labels(ctx.answers.frame())).toEqual(BLANK);
      expect(ctx.logs).toContain('info: streamdock: экран скиллов закрыт — нажат скилл brs');
    });

    it('короткое в непустое поле — дописывается: черновик во время хода', async () => {
      const ctx = busy();
      ctx.world.box = 'черновик ';
      const shown = open(ctx);
      await ctx.answers.press(1, shown.version);
      expect(await ctx.finish([shown.version])).toEqual([SENT]);
      expect(ctx.world.box).toBe('черновик /worklog\n');
    });

    it('удержание — вставка в пустое поле и Enter: Claude Code ставит промпт в очередь хода', async () => {
      const ctx = busy();
      const shown = open(ctx);
      const res = await ctx.answers.press(2, shown.version, { hold: true });
      expect(res.status).toBe(200);
      expect(labels(res.body)).toEqual(BLANK);
      expect(await ctx.finish([shown.version])).toEqual([SENT]);
      expect(ctx.sends()).toEqual([
        ['send', 42, 0, '/brainstorming\n', { paste: true }],
        ['send', 42, 0, '\r', { paste: false }],
      ]);
    });

    it('удержание при непустом поле — отказ, как у «сделано», ничего не отправлено', async () => {
      const ctx = busy();
      ctx.world.box = 'черновик';
      const shown = open(ctx);
      await ctx.answers.press(1, shown.version, { hold: true });
      expect(await ctx.finish([shown.version])).toEqual(refused('поле ввода не пустое'));
      expect(ctx.sends()).toEqual([]);
    });

    it('в паузе перехода — 409, ничего не печатается', async () => {
      const ctx = busy();
      const shown = ctx.answers.more().body;
      expect((await ctx.answers.press(1, shown.version)).status).toBe(409);
      ctx.flush();
      expect(ctx.sends()).toEqual([]);
    });

    it('ход кончился, пока экран открыт, — отказ «агент закончил ход», в поле ничего', async () => {
      const ctx = busy();
      const shown = open(ctx);
      Object.assign(ctx.world.sessions.demo, { state: 'review', choices: choices('c2') });
      expect((await ctx.answers.press(1, shown.version)).status).toBe(200);
      expect(await ctx.finish([shown.version])).toEqual(refused('агент закончил ход'));
      expect(ctx.sends()).toEqual([]);
    });

    it('ход кончился без вопросов — тоже отказ, и удержанием', async () => {
      const ctx = busy();
      const shown = open(ctx);
      ctx.world.sessions.demo.state = 'idle';
      await ctx.answers.press(1, shown.version, { hold: true });
      expect(await ctx.finish([shown.version])).toEqual(refused('агент закончил ход'));
      expect(ctx.sends()).toEqual([]);
    });

    it('агент открыл диалог, пока экран открыт, — отказ', async () => {
      const ctx = busy();
      const shown = open(ctx);
      ctx.world.sessions.demo.question = 'Какой цвет?';
      await ctx.answers.press(1, shown.version);
      expect(await ctx.finish([shown.version])).toEqual(refused('агент ждёт выбора в диалоге'));
      expect(ctx.sends()).toEqual([]);
    });

    it('запрос разрешения посреди хода (state question) — отказ по диалогу, не «закончил ход»', async () => {
      const ctx = busy();
      const shown = open(ctx);
      ctx.world.sessions.demo.state = 'question';
      await ctx.answers.press(1, shown.version);
      expect(await ctx.finish([shown.version])).toEqual(refused('агент ждёт выбора в диалоге'));
      expect(ctx.sends()).toEqual([]);
    });

    it('скилл сместился в списке — отказ', async () => {
      const ctx = busy();
      const shown = open(ctx);
      ctx.world.sessions.demo.commands = SKILLS.slice(1);
      await ctx.answers.press(1, shown.version);
      expect(await ctx.finish([shown.version])).toEqual(refused('список скиллов изменился'));
      expect(ctx.sends()).toEqual([]);
    });

    it('активно другое окно — отказ', async () => {
      const ctx = busy();
      const shown = open(ctx);
      ctx.world.active = 20;
      await ctx.answers.press(1, shown.version);
      expect(await ctx.finish([shown.version])).toEqual(refused('активно другое окно'));
      expect(ctx.sends()).toEqual([]);
    });

    it('новое «...» после нажатия снова открывает скиллы, а второй скилл с Enter не уходит раньше REPLY_HOLD_MS', async () => {
      const ctx = busy();
      const first = open(ctx);
      await ctx.answers.press(1, first.version, { hold: true });
      expect(await ctx.finish([first.version])).toEqual([SENT]);
      const again = open(ctx);
      expect(labels(again)[0]).toBe('log');
      expect((await ctx.answers.press(2, again.version, { hold: true })).status).toBe(409);
    });
  });
});

describe('повтор скилла: Enter вместо второй вставки (Стас 06.12)', () => {
  const SKILLS = [{ label: 'log', text: '/worklog' }, { label: 'close', text: '/close-task' }];
  const typing = (world) => (text) => {
    world.box = text === '\r' ? '' : `${world.box}${text}`;
    return { ok: true };
  };
  const texts = (ctx) => ctx.sends().map(([, , , text]) => text);
  /** Ряд «сделано»: ход закончен, вопросов нет. */
  const done = (over = {}) => {
    const ctx = setup();
    Object.assign(ctx.world.sessions.demo, { state: 'idle', choices: null, commands: SKILLS, ...over });
    ctx.world.send = typing(ctx.world);
    return ctx;
  };
  /** Короткое нажатие и конец печати, выждав паузу: повтор дальше 100 мс. */
  const tap = (ctx, key) => ctx.pressNow(key);

  describe('a: поле кончается вставленной командой — Enter, не печать', () => {
    it('второе нажатие: вставка, потом один Enter, поле ушло целиком', async () => {
      const ctx = done();
      expect((await tap(ctx, 1)).outcome).toEqual(SENT);
      expect(ctx.world.box).toBe('/worklog\n');
      expect((await tap(ctx, 1)).outcome).toEqual(SENT);
      expect(ctx.sends()).toEqual([['send', 42, 0, '/worklog\n', { paste: true }], ['send', 42, 0, '\r', { paste: false }]]);
      expect(ctx.world.box).toBe('');
      expect(ctx.logs.some((l) => /повтор скилла.*Enter вместо вставки/.test(l))).toBe(true);
      expect(ctx.logs.some((l) => /команда, сессия sess-demo, клавиша 1.*отправлено с Enter/.test(l))).toBe(true);
    });

    it('после Enter следующее нажатие снова вставляет', async () => {
      const ctx = done();
      await tap(ctx, 1);
      await tap(ctx, 1);
      await tap(ctx, 1);
      expect(texts(ctx)).toEqual(['/worklog\n', '\r', '/worklog\n']);
    });

    it('поле с чужим текстом перед командой тоже кончается ею — Enter', async () => {
      const ctx = done();
      ctx.world.box = 'свой текст\n';
      await tap(ctx, 1);
      await tap(ctx, 1);
      expect(texts(ctx)).toEqual(['/worklog\n', '\r']);
    });

    it('повтор сразу в очереди за первым (дальше 100 мс): Enter, а не вторая вставка', async () => {
      const ctx = done();
      const { versions } = await ctx.pressSeries([1, 1], 150);
      expect(await ctx.finish(versions)).toEqual([SENT, SENT]);
      expect(texts(ctx)).toEqual(['/worklog\n', '\r']);
    });

    it('Enter не ушёл (неясно) — unclear, запись сброшена: следующее нажатие вставляет', async () => {
      const ctx = done();
      await tap(ctx, 1);
      ctx.world.send = () => ({ ok: false, unknown: true, reason: 'таймаут' });
      expect((await tap(ctx, 1)).outcome).toEqual(UNCLEAR);
      ctx.world.send = typing(ctx.world);
      expect((await tap(ctx, 1)).outcome).toEqual(SENT);
      expect(texts(ctx)).toEqual(['/worklog\n', '\r', '/worklog\n']);
    });
  });

  describe('b: поле изменилось — обычная вставка', () => {
    it('дописан аргумент после команды', async () => {
      const ctx = done();
      await tap(ctx, 1);
      ctx.world.box += 'аргумент';
      await tap(ctx, 1);
      expect(texts(ctx)).toEqual(['/worklog\n', '/worklog\n']);
    });

    it('легла другая команда', async () => {
      const ctx = done();
      await tap(ctx, 1);
      await tap(ctx, 2);
      await tap(ctx, 1);
      expect(texts(ctx)).toEqual(['/worklog\n', '/close-task\n', '/worklog\n']);
    });

    it('человек очистил поле', async () => {
      const ctx = done();
      await tap(ctx, 1);
      ctx.world.box = '';
      await tap(ctx, 1);
      expect(texts(ctx)).toEqual(['/worklog\n', '/worklog\n']);
    });

    it('команда в поле не последняя — вставка', async () => {
      const ctx = done();
      await tap(ctx, 1);
      ctx.world.box = '/worklog\nпотом текст';
      await tap(ctx, 1);
      expect(texts(ctx)).toEqual(['/worklog\n', '/worklog\n']);
    });

    it('в поле тот же текст, но прошлого нажатия не было — вставка', async () => {
      const ctx = done();
      ctx.world.box = '/worklog';
      await tap(ctx, 1);
      expect(texts(ctx)).toEqual(['/worklog\n']);
    });

    it('удержание не жмёт Enter повтором: идёт как раньше, в пустое поле', async () => {
      const ctx = done();
      await tap(ctx, 1);
      ctx.world.time += 1000;
      const { version } = ctx.answers.frame();
      const accepted = await ctx.answers.press(1, version, { hold: true });
      ctx.flush();
      expect(accepted.status).toBe(200);
      expect(await ctx.outcomeOf(version)).toEqual(REFUSED);
      expect(texts(ctx)).toEqual(['/worklog\n']);
    });

    it('другая сессия в том же окне — запись не действует', async () => {
      const ctx = done();
      await tap(ctx, 1);
      ctx.world.sessions.demo = session('sess-new', 'demo', { state: 'idle', choices: null, commands: SKILLS });
      expect((await tap(ctx, 1)).outcome).toEqual(SENT);
      expect(texts(ctx)).toEqual(['/worklog\n', '/worklog\n']);
    });
  });

  describe('c: везде, где на клавише скилл', () => {
    it('экран скиллов при вопросах: Enter отправляет поле целиком', async () => {
      const ctx = setup();
      Object.assign(ctx.world.sessions.demo, { commands: SKILLS });
      ctx.world.send = typing(ctx.world);
      const reopen = async () => {
        const { body } = ctx.answers.more();
        ctx.world.time += 1000;
        const accepted = await ctx.answers.press(1, body.version);
        expect(accepted.status).toBe(200);
        ctx.flush();
        return ctx.outcomeOf(body.version);
      };
      expect(await reopen()).toEqual(SENT);
      expect(await reopen()).toEqual(SENT);
      expect(texts(ctx)).toEqual(['/worklog\n', '\r']);
      expect(ctx.world.box).toBe('');
    });

    it('экран скиллов во время хода: Enter ставит промпт в очередь хода', async () => {
      const ctx = setup();
      Object.assign(ctx.world.sessions.demo, { state: 'active', choices: null, commands: SKILLS });
      ctx.world.send = typing(ctx.world);
      const press = async () => {
        const { body } = ctx.answers.more();
        ctx.world.time += 1000;
        const accepted = await ctx.answers.press(2, body.version);
        expect(accepted.status).toBe(200);
        ctx.flush();
        return ctx.outcomeOf(body.version);
      };
      expect(await press()).toEqual(SENT);
      expect(await press()).toEqual(SENT);
      expect(texts(ctx)).toEqual(['/close-task\n', '\r']);
    });

    it('свободный вопрос: скилл рядом с да / делай сам тоже жмёт Enter', async () => {
      const ctx = done({ state: 'review', freeQuestion: true });
      await tap(ctx, 3);
      await tap(ctx, 3);
      expect(texts(ctx)).toEqual(['/worklog\n', '\r']);
    });
  });

  describe('d: те же проверки перед Enter', () => {
    const cases = {
      'активно другое окно': ({ world }) => { world.active = 20; },
      'окно сменилось, пока читался экран': ({ world }) => { world.on.getText = () => { world.active = 20; }; },
      'в окне другая сессия': ({ world }) => { world.fresh = session('sess-new', 'demo', { state: 'idle', choices: null, commands: SKILLS }); },
      'агент начал работу': ({ world }) => { world.fresh = session('sess-demo', 'demo', { state: 'active', choices: null, commands: SKILLS }); },
      'на клавише уже другой скилл': ({ world }) => { world.fresh = session('sess-demo', 'demo', { state: 'idle', choices: null, commands: SKILLS.slice(1) }); },
      'на экране нет поля ввода': ({ world }) => { world.box = null; },
      'чужой заголовок панели': ({ world }) => { world.panes = [{ pane_id: 0, title: '✳ чужая' }]; },
    };

    it.each(Object.entries(cases))('отказ без Enter: %s', async (_name, change) => {
      const ctx = done();
      await tap(ctx, 1);
      change(ctx);
      expect((await tap(ctx, 1)).outcome).toEqual(REFUSED);
      expect(texts(ctx)).toEqual(['/worklog\n']);
    });

    it('после отказа запись сброшена: следующее нажатие вставляет, а не жмёт Enter', async () => {
      const ctx = done();
      await tap(ctx, 1);
      ctx.world.active = 20;
      expect((await tap(ctx, 1)).outcome).toEqual(REFUSED);
      ctx.world.active = 10;
      expect((await tap(ctx, 1)).outcome).toEqual(SENT);
      expect(texts(ctx)).toEqual(['/worklog\n', '/worklog\n']);
    });

    it('откат очереди сбрасывает запись', async () => {
      const ctx = done();
      await tap(ctx, 1);
      ctx.world.send = () => ({ ok: false, reason: 'не запустился' });
      expect((await tap(ctx, 2)).outcome).toEqual(REFUSED);
      ctx.world.send = typing(ctx.world);
      ctx.world.box = '/worklog\n';
      await tap(ctx, 1);
      expect(texts(ctx)).toEqual(['/worklog\n', '/close-task\n', '/worklog\n']);
    });
  });

  describe('дребезг', () => {
    it('до 100 мс — 409 и одна вставка; с 100 мс принимается (и жмёт Enter)', async () => {
      const ctx = done();
      const first = await ctx.answers.press(1, ctx.answers.frame().version);
      expect(first.status).toBe(200);
      ctx.world.time += 99;
      const bounce = await ctx.answers.press(1, first.body.version);
      expect(bounce.status).toBe(409);
      await ctx.settle();
      expect(texts(ctx)).toEqual(['/worklog\n']);
      ctx.world.time += 1;
      expect((await ctx.answers.press(1, bounce.body.version)).status).toBe(200);
      await ctx.settle();
      expect(texts(ctx)).toEqual(['/worklog\n', '\r']);
    });
  });
});
