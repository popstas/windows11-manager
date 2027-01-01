import { describe, it, expect, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createSessionAnswers, badPressBody, REPLY_HOLD_MS } from './session-answers.js';
import { startHttpServer } from '../../http-server.js';
import { readAnswer as readAnswerFile } from '../asked.js';
import { ANSWERED, NEWER } from './answers-history.js';
import { closedUnread } from './closed-answers.js';
import { createResumeAnswer } from './resume-answer.js';
import { createReplyGuard } from './reply-guard.js';
import { codexScreen, codexStatusScreen, collapsedCodexScreen } from '../fixtures/codex-screen.fixture.js';
import { agyScreen, scrolledAgyScreen } from '../fixtures/agy-screen.fixture.js';

// Всё внешнее подменено: ни окон, ни wezterm, ни сети. Тексты придуманы.
const WEZ = 'C:\\Program Files\\WezTerm\\wezterm-gui.exe';
const RULE = '─'.repeat(40);
const LINE = 'Придуманный ответ про выбор цвета кнопки?';
const MARK = 'Придуманныйответпровыборцветакнопки';
const DIALOG = fs.readFileSync(new URL('../fixtures/dialog-single.txt', import.meta.url), 'utf8');
const MULTI = fs.readFileSync(new URL('../fixtures/dialog-multiselect.txt', import.meta.url), 'utf8');
const MULTI_SCROLLED = fs.readFileSync(new URL('../fixtures/dialog-multiselect-scrolled.txt', import.meta.url), 'utf8');
// `get-text --escapes`, nb, Claude Code 2.1.358: сообщение в очереди, в пустом поле бледная подсказка.
const QUEUED = fs.readFileSync(new URL('../fixtures/claude-queued.txt', import.meta.url), 'utf8');
const AGY_SLASH_COMPACT = fs.readFileSync(new URL('../fixtures/agy-slash-compact.txt', import.meta.url), 'utf8');
const QUEUE_HINT = '\x1b[0;2mPress up to edit queued messages';
const choicesScreen = (box, line = LINE) => [`● ${line}`, '', `${RULE} demo ─`, `❯\u00a0${box}`, RULE, '  status', ''].join('\n');

const choices = (id = 'c1') => ({
  id, questions: [{ n: 1, options: ['a', 'b'] }, { n: 2, options: ['a', 'b', 'c'] }], marks: [MARK],
});
const ASKED = {
  c1: {
    questions: [
      { n: 1, text: 'Поставить обход?', options: { a: 'Да (рекомендую)', b: 'Нет' }, recommended: 'a' },
      { n: 2, text: 'Куда класть ноту?', options: { a: 'Notes', b: 'Notes/2026', c: 'Inbox' }, recommended: null },
    ],
  },
};

const row = (id, label, windowId, over = {}) => ({
  id, label, title: label, windowId, open: true, agentState: 'review', agentSeen: false, agentAsks: true,
  agentQuestionOpen: false, lastActivity: 100, ...over,
});

function setup(deps = {}) {
  const world = {
    rows: [row('s1', 'alpha', 10, { lastActivity: 200 }), row('s2', 'beta', 20, { lastActivity: 100 })],
    windows: {
      10: { path: WEZ, processId: 42, title: 'alpha' },
      20: { path: WEZ, processId: 43, title: 'beta' },
    },
    found: {
      alpha: { sessionId: 's1', title: 'alpha', state: 'review', choices: choices('c1'), questionText: '' },
      beta: { sessionId: 's2', title: 'beta', state: 'review', choices: choices('c2'), questionText: '' },
    },
    fresh: {}, // title → ответ свежего чтения, если он должен отличаться
    asked: { ...ASKED },
    screens: { 42: choicesScreen(''), 43: choicesScreen('') },
    paneTitles: { 42: '✳ alpha', 43: '✳ beta' },
    sendResult: () => ({ ok: true }),
    onSend: null, // что случится, пока send выполняется
    screen: choicesScreen,
    time: 1_000_000,
  };
  const sent = [];
  const logs = [];
  let n = 0;
  const winMan = {
    claudeWtSessions: vi.fn(() => ({ ok: true, sessions: world.rows, ...(world.heads ? { heads: world.heads } : {}), closed: world.closedIds })),
    getWindowById: vi.fn((hwnd) => {
      const w = world.windows[hwnd];
      return w ? { path: w.path, processId: w.processId, getTitle: () => w.title } : null;
    }),
    claudeWtWindowChoices: vi.fn(({ title }, { fresh = false } = {}) => (
      fresh && world.fresh[title] !== undefined ? world.fresh[title] : world.found[title] ?? null)),
    getClaudeWtConfig: () => ({ progressDir: 'p' }),
    getVisibleWindowIds: vi.fn(() => Object.keys(world.windows).map(Number)),
  };
  const wezterm = {
    list: vi.fn(async (pid) => ({ ok: true, out: JSON.stringify(world.panes?.[pid] ?? [{ pane_id: 0, title: world.paneTitles[pid] }]) })),
    getText: vi.fn(async (pid) => {
      await world.onGetText?.(pid);
      return { ok: true, out: world.screens[pid] };
    }),
    send: vi.fn(async (pid, pane, text, opts) => {
      sent.push([pid, text, opts.paste]);
      await world.onSend?.(text);
      const res = world.sendResult(text);
      // `pasteShows` — как поле показывает вставку (плашка, отступы).
      if (res.ok && opts.paste && world.lands !== false) world.screens[pid] = world.screen(world.pasteShows?.(text) ?? text);
      if (res.ok && text === '\r' && !world.enterKept) world.screens[pid] = world.screen('');
      return res;
    }),
  };
  const resume = deps.makeResume?.({ winMan, world });
  // Новый экземпляр на том же мире — перезапуск службы.
  const restart = () => createSessionAnswers({
    winMan, wezterm,
    log: (msg, level = 'info') => logs.push(`${level}: ${msg}`),
    now: () => world.time,
    randomId: () => `v${++n}`,
    sleep: async (ms) => { world.time += ms; },
    readAsked: (dir, sessionId, choicesId) => world.asked[choicesId] ?? null,
    readAnswers: (dir, sessionId) => world.items?.[sessionId] ?? [],
    readProgress: (dir, sessionId) => ({
      state: world.found[world.rows.find((r) => r.id === sessionId)?.title]?.state ?? 'review', humanAt: 0,
      ...world.progress?.[sessionId],
    }),
    // Как readDialog: файл того же вопроса state.json, `questions` списком.
    readDialog: (dir, sessionId, question) => {
      const f = world.dialogs?.[sessionId];
      if (!f || f.question !== question || !Array.isArray(f.questions)) return null;
      return { questions: f.questions, ...(f.message ? { message: f.message } : {}), ...(f.toolUseId ? { toolUseId: f.toolUseId } : {}) };
    },
    ...deps,
    ...(resume ? { resume } : {}),
  });
  return { world, sent, logs, winMan, wezterm, answers: restart(), restart };
}

describe('трёхзначные номера вопросов', () => {
  it('печатает 100a 101b по порядку номеров', async () => {
    const { answers, world, sent } = setup();
    const questions = [100, 101].map((n) => ({ n, options: ['a', 'b'] }));
    world.found.alpha.choices = { id: 'c1', questions, marks: [MARK] };
    world.asked.c1 = { questions: questions.map(({ n }) => ({ n, text: 'Да?', options: { a: 'Да', b: 'Нет' }, recommended: null })) };
    const { version } = await answers.frame('s1');
    const picks = [{ n: 101, letter: 'b' }, { n: 100, letter: 'a' }];
    expect((await answers.press({ id: 's1', version, picks })).body.result).toBe('sent');
    expect(sent).toEqual([[42, '100a 101b', true], [42, '\r', false]]);
  });
});

describe('Codex Answer delivery', () => {
  function codexSetup() {
    const ctx = setup();
    const { world } = ctx;
    Object.assign(world.found.alpha, { vendor: 'codex', source: 'codex-choices', turnId: 'c1' });
    world.screen = (text) => codexScreen(text, LINE);
    world.screens[42] = world.screen('');
    return ctx;
  }
  const picks = [{ n: 1, letter: 'a' }, { n: 2, letter: 'b' }];

  it.each([
    ['choices plus Alt+Q note', picks, 'Please explain this part', '1a 2b\n\nPlease explain this part'],
    ['Alt+Q alone', [], 'Please explain this part', 'Please explain this part'],
    ['choices', picks, undefined, '1a 2b'],
    ['marked choice', [{ n: 1, letter: 'a', auto: true }, picks[1]], undefined, '1a! 2b'],
  ])('%s uses the same parser before paste, Enter and confirmation', async (_name, selected, notes, text) => {
    const { answers, sent } = codexSetup();
    const frame = await answers.frame('s1');
    expect(frame.kind).toBe('choices');
    expect((await answers.press({ id: 's1', version: frame.version, picks: selected, notes })).body.result).toBe('sent');
    expect(sent).toEqual([[42, text, true], [42, '\r', false]]);
  });

  it('review accepts a free reply and sends it only once', async () => {
    const { answers, world, sent } = codexSetup();
    Object.assign(world.found.alpha, { choices: null, turnAt: 200.1, summary: 'Finished' });
    world.rows[0].agentAsks = false;
    const { version } = await answers.frame('s1');
    expect((await answers.press({ id: 's1', version, picks: [], notes: 'Continue' })).body.result).toBe('sent');
    expect((await answers.press({ id: 's1', version, picks: [], notes: 'Continue' })).status).toBe(409);
    expect(sent).toEqual([[42, 'Continue', true], [42, '\r', false]]);
  });

  it('never routes indexed Codex through a Claude prompt', async () => {
    const { answers, world, sent } = codexSetup();
    world.screens[42] = choicesScreen('');
    expect(await answers.frame('s1')).toMatchObject({ kind: 'none' });
    expect(sent).toEqual([]);
  });

  it.each([
    ['new pane', (world) => { world.panes = { 42: [{ pane_id: 1, title: 'alpha' }] }; }],
    ['new question', (world) => { world.found.alpha = { ...world.found.alpha, choices: choices('next'), turnId: 'next' }; }],
    ['manual edit', (world) => { world.pasteShows = (text) => text + ' foreign draft'; }],
    ['characters dropped', (world) => { world.pasteShows = (text) => text.slice(0, -1); }],
    ['collapsed paste', (world) => { world.screen = () => collapsedCodexScreen(LINE); }],
    ['unverifiable Claude paste token', (world) => { world.pasteShows = () => '[Pasted text #1]'; }],
    ['timeout', (world) => { world.lands = false; }],
  ])('%s after paste leaves the draft and never presses Enter or retries', async (_name, change) => {
    const { answers, world, sent } = codexSetup();
    const { version } = await answers.frame('s1');
    world.onSend = (text) => { if (text !== '\r') change(world); };
    const result = await answers.press({ id: 's1', version, picks });
    expect(result.body.result).toBe('unclear');
    expect(sent).toEqual([[42, '1a 2b', true]]);
    const frame = await answers.frame('s1');
    if (frame.kind === 'choices') await answers.press({ id: 's1', version: frame.version, picks });
    expect(sent).toHaveLength(1);
  });

  it('marks visible neither before nor after the paste: sent', async () => {
    const { answers, world, sent } = codexSetup();
    world.screen = (text) => codexScreen(text, 'Another reply');
    world.screens[42] = world.screen('');
    const { version } = await answers.frame('s1');
    expect((await answers.press({ id: 's1', version, picks })).body.result).toBe('sent');
    expect(sent).toEqual([[42, '1a 2b', true], [42, '\r', false]]);
  });

  it('a new draft before pressing is preserved', async () => {
    const { answers, world, sent } = codexSetup();
    const { version } = await answers.frame('s1');
    world.screens[42] = world.screen('My draft');
    expect((await answers.press({ id: 's1', version, picks })).body.result).toBe('refused');
    expect(sent).toEqual([]);
  });

  it('an unknown screen after Enter is not reported as confirmed delivery', async () => {
    const { answers, world, sent } = codexSetup();
    const { version } = await answers.frame('s1');
    world.onSend = (text) => { if (text === '\r') { world.enterKept = true; world.screens[42] = 'Unknown screen'; } };
    expect((await answers.press({ id: 's1', version, picks })).body.result).toBe('unclear');
    expect(sent).toEqual([[42, '1a 2b', true], [42, '\r', false]]);
  });

  it('does not answer native Codex dialogs through the Claude dialog parser', async () => {
    const { answers, world, sent } = codexSetup();
    Object.assign(world.found.alpha, { choices: null, state: 'question', questionText: 'Which color?', question: true });
    Object.assign(world.rows[0], { agentAsks: false, agentQuestionOpen: true, agentState: 'question' });
    world.screens[42] = DIALOG;
    expect(await answers.frame('s1')).toMatchObject({ kind: 'none' });
    expect(sent).toEqual([]);
  });

  it.each([
    { turnId: undefined, turnAt: 0 }, { turnId: 'another' }, { vendor: undefined },
  ])('invalid Codex metadata never falls back to review: %j', async (change) => {
    const { answers, world, sent } = codexSetup();
    Object.assign(world.found.alpha, change);
    expect(await answers.frame('s1')).toMatchObject({ kind: 'none' });
    expect(sent).toEqual([]);
  });

  it.each(['pane', 'window', 'process'])('a choices frame is bound to its original Codex %s', async (what) => {
    const { answers, world, sent } = codexSetup();
    const { version } = await answers.frame('s1');
    if (what === 'pane') world.panes = { 42: [{ pane_id: 1, title: 'alpha' }] };
    else {
      if (what === 'window') {
        world.rows[0].windowId = 20;
        world.windows[20] = { ...world.windows[10], processId: 50 };
      } else world.windows[10].processId = 50;
      world.screens[50] = world.screen('');
      world.paneTitles[50] = 'alpha';
    }
    expect((await answers.press({ id: 's1', version, picks })).body.result).toBe('refused');
    expect(sent).toEqual([]);
  });

  it('collapsed insertion explains the uncertainty and removes this turn from waiting', async () => {
    const { answers, world } = codexSetup();
    const { version } = await answers.frame('s1');
    world.onSend = () => { world.screen = () => collapsedCodexScreen(LINE); };
    const response = await answers.press({ id: 's1', version, picks });
    expect(response.body.result).toBe('unclear');
    expect(response.body.reason).toMatch(/свёрнут|провер|подтвержд/);
    expect(response.body.frame.reason).not.toBe('ответ отправлен');
    expect(response.body.frame.waiting.some((s) => s.id === 's1')).toBe(false);
  });

  it('soft-wrapped long Codex reply passes sameInput and presses Enter', async () => {
    const { answers, world, sent } = codexSetup();
    Object.assign(world.found.alpha, { choices: null, turnAt: 200.1, summary: 'Finished' });
    world.rows[0].agentAsks = false;
    const text = `Ответ на длинный вопрос ${'слово12345'.repeat(12)} без разрывов`;
    expect(text.length).toBeGreaterThan(150);
    world.pasteShows = (t) => `${t.slice(0, 50)}\n${t.slice(50, 105)}\n${t.slice(105)}`;
    const { version } = await answers.frame('s1');
    expect((await answers.press({ id: 's1', version, picks: [], notes: text })).body.result).toBe('sent');
    expect(sent).toEqual([[42, text, true], [42, '\r', false]]);
  });

  it('matching collapsed Codex paste presses Enter and confirms cleared box', async () => {
    const { answers, world, sent } = codexSetup();
    Object.assign(world.found.alpha, { choices: null, turnAt: 200.1, summary: 'Finished' });
    world.rows[0].agentAsks = false;
    const text = 'а'.repeat(2110);
    world.onSend = (t) => {
      if (t !== '\r') world.screen = () => collapsedCodexScreen(LINE);
      else world.screen = (box) => codexScreen(box, LINE);
    };
    const { version } = await answers.frame('s1');
    expect((await answers.press({ id: 's1', version, picks: [], notes: text })).body.result).toBe('sent');
    expect(sent).toEqual([[42, text, true], [42, '\r', false]]);
  });

  it('collapsed Codex paste with stray text beside pill returns unclear without Enter', async () => {
    const { answers, world, sent } = codexSetup();
    Object.assign(world.found.alpha, { choices: null, turnAt: 200.1, summary: 'Finished' });
    world.rows[0].agentAsks = false;
    const text = 'а'.repeat(2110);
    world.onSend = () => {
      world.screen = () => collapsedCodexScreen(LINE).replace('[Pasted Content 2110 chars]', '[Pasted Content 2110 chars] extra');
    };
    const { version } = await answers.frame('s1');
    const response = await answers.press({ id: 's1', version, picks: [], notes: text });
    expect(response.body.result).toBe('unclear');
    expect(response.body.reason).toMatch(/свёрнут|провер|подтвержд/);
    expect(response.body.frame.waiting.some((s) => s.id === 's1')).toBe(false);
    expect(sent).toEqual([[42, text, true]]);
  });

  it('collapsed Codex paste stuck after Enter reports unclear with в поле ввода текст', async () => {
    const { answers, world, sent, logs } = codexSetup();
    Object.assign(world.found.alpha, { choices: null, turnAt: 200.1, summary: 'Finished' });
    world.rows[0].agentAsks = false;
    const text = 'а'.repeat(2110);
    world.enterKept = true;
    world.onSend = (t) => {
      if (t !== '\r') world.screen = () => collapsedCodexScreen(LINE);
    };
    const { version } = await answers.frame('s1');
    const response = await answers.press({ id: 's1', version, picks: [], notes: text });
    expect(response.body.result).toBe('unclear');
    expect(logs.some((l) => l.includes('в поле ввода текст'))).toBe(true);
    expect(sent).toEqual([[42, text, true], [42, '\r', false]]);
  });

  it('the live post-paste status footer without shortcut hints still permits verified Enter', async () => {
    const { answers, world, sent } = codexSetup();
    const { version } = await answers.frame('s1');
    world.onSend = () => { world.screen = (text) => codexStatusScreen(text, LINE); };
    expect((await answers.press({ id: 's1', version, picks })).body.result).toBe('sent');
    expect(sent).toEqual([[42, '1a 2b', true], [42, '\r', false]]);
  });

  it('an explicit new choice works after a known refusal before any paste', async () => {
    const { answers, world, sent } = codexSetup();
    const { version } = await answers.frame('s1');
    world.screens[42] = codexScreen('', LINE).split('\n').slice(0, 4).join('\n');
    expect((await answers.press({ id: 's1', version, picks })).body.result).toBe('refused');
    expect(sent).toEqual([]);
    world.screens[42] = codexStatusScreen('', LINE);
    world.screen = (text) => codexStatusScreen(text, LINE);
    const next = await answers.frame('s1');
    expect(next.kind).toBe('choices');
    expect((await answers.press({ id: 's1', version: next.version, picks })).body.result).toBe('sent');
    expect(sent).toHaveLength(2);
  });
});

describe('agy Answer delivery', () => {
  function agySetup(deps = {}) {
    const ctx = setup(deps);
    const { world } = ctx;
    Object.assign(world.found.alpha, { vendor: 'agy', source: 'agy', turnId: 'c1' });
    world.screen = (text) => agyScreen(text, LINE);
    world.screens[42] = world.screen('');
    return ctx;
  }
  const picks = [{ n: 1, letter: 'a' }, { n: 2, letter: 'b' }];

  it.each([
    ['choices plus note', picks, 'Пояснение к ответу', '1a 2b\n\nПояснение к ответу'],
    ['notes alone', [], 'Только комментарий', 'Только комментарий'],
    ['choices', picks, undefined, '1a 2b'],
    ['помеченный выбор', [{ n: 1, letter: 'a', auto: true }, picks[1]], undefined, '1a! 2b'],
  ])('%s доставляется в поле agy с проверкой экрана и Enter', async (_name, selected, notes, text) => {
    const { answers, sent } = agySetup();
    const frame = await answers.frame('s1');
    expect(frame.kind).toBe('choices');
    expect((await answers.press({ id: 's1', version: frame.version, picks: selected, notes })).body.result).toBe('sent');
    expect(sent).toEqual([[42, text, true], [42, '\r', false]]);
  });

  it('метки на экране нет ни до вставки, ни после — sent', async () => {
    const { answers, world, sent } = agySetup();
    world.screen = (text) => agyScreen(text, 'Другой ответ');
    world.screens[42] = world.screen('');
    const { version } = await answers.frame('s1');
    expect((await answers.press({ id: 's1', version, picks })).body.result).toBe('sent');
    expect(sent).toEqual([[42, '1a 2b', true], [42, '\r', false]]);
  });

  it('review agy отдаёт полный ответ и отправляет свободную реплику ровно один раз', async () => {
    const { answers, world, sent } = agySetup({
      readAnswer: (_dir, _sid, _turnAt, progress) => (progress?.turnId === 'c1' ? 'Полный ответ agy' : null),
    });
    Object.assign(world.found.alpha, { choices: null, turnAt: 200.1, summary: 'Кратко' });
    world.rows[0].agentAsks = false;
    const frame = await answers.frame('s1');
    expect(frame).toMatchObject({ kind: 'review', text: 'Полный ответ agy', textFrom: 'answer' });
    expect((await answers.press({ id: 's1', version: frame.version, picks: [], notes: 'Продолжай' })).body.result).toBe('sent');
    expect((await answers.press({ id: 's1', version: frame.version, picks: [], notes: 'Продолжай' })).status).toBe(409);
    expect(sent).toEqual([[42, 'Продолжай', true], [42, '\r', false]]);
  });

  it('не принимает экран Claude, сохраняет черновик, отказывает в диалоге agy и при прокрученной вставке не жмёт Enter', async () => {
    const { answers, world, sent } = agySetup();
    // Экран Claude для agy не подходит
    world.screens[42] = choicesScreen('');
    expect(await answers.frame('s1')).toMatchObject({ kind: 'none' });

    // Черновик пользователя сохраняется
    world.screens[42] = world.screen('');
    const f1 = await answers.frame('s1');
    world.screens[42] = world.screen('Мой черновик');
    expect((await answers.press({ id: 's1', version: f1.version, picks })).body.result).toBe('refused');
    expect(sent).toEqual([]);

    // Прокрученная вставка (`↑ 14 more lines`) -> unclear без Enter и выпадает из waiting
    world.screens[42] = world.screen('');
    const f2 = await answers.frame('s1');
    world.onSend = () => { world.screen = () => scrolledAgyScreen(LINE); };
    const r2 = await answers.press({ id: 's1', version: f2.version, picks });
    expect(r2.body.result).toBe('unclear');
    expect(r2.body.frame.waiting.some((s) => s.id === 's1')).toBe(false);
    expect(sent).toEqual([[42, '1a 2b', true]]);

    // Нативный диалог agy не поддерживается
    const { answers: a2, world: w2, sent: s2 } = agySetup();
    Object.assign(w2.found.alpha, { choices: null, state: 'question', questionText: 'Разрешить?', question: true });
    Object.assign(w2.rows[0], { agentAsks: false, agentQuestionOpen: true, agentState: 'question' });
    expect(await a2.frame('s1')).toMatchObject({ kind: 'none', reason: 'диалог Antigravity не поддерживается' });
    expect(s2).toEqual([]);
  });

  it('неизвестный агент: отказ «агент zzz не поддерживается», в окно ничего не печатается', async () => {
    const { answers, world, sent } = agySetup();
    Object.assign(world.found.alpha, { vendor: 'zzz', source: undefined });
    const frame = await answers.frame('s1');
    expect(frame).toMatchObject({ kind: 'none', reason: 'агент zzz не поддерживается' });
    expect((await answers.press({ id: 's1', version: frame.version, picks })).body.result).not.toBe('sent');
    expect(sent).toEqual([]);
  });

  it('неподтверждённый уход после Enter (неизвестный экран) — unclear, а смена адресата — refused', async () => {
    const { answers, world, sent } = agySetup();
    const f1 = await answers.frame('s1');
    world.onSend = (text) => { if (text === '\r') { world.enterKept = true; world.screens[42] = 'Unknown screen'; } };
    expect((await answers.press({ id: 's1', version: f1.version, picks })).body.result).toBe('unclear');
    expect(sent).toEqual([[42, '1a 2b', true], [42, '\r', false]]);

    const { answers: a2, world: w2, sent: s2 } = agySetup();
    const f2 = await a2.frame('s1');
    w2.panes = { 42: [{ pane_id: 1, title: 'alpha' }] };
    expect((await a2.press({ id: 's1', version: f2.version, picks })).body.result).toBe('refused');
    expect(s2).toEqual([]);
  });

  const fullAgyNotes = Array.from(
    { length: 12 },
    (_, i) => `Строка ${i + 1}: длинный текст заметки чтобы проверить сворачивает ли agy вставку в плашку или нет`,
  ).join('\n');

  it('soft-wrapped 1a + аннотации в agy проходят sameInput и жмут Enter', async () => {
    const { answers, world, sent } = agySetup();
    const notes = 'Длинный комментарий для проверки мягкого переноса строки в поле ввода агента чтобы длина превышала ширину окна терминала.';
    const expected = `1a\n\n${notes}`;
    world.pasteShows = (t) => t.replace('ширину окна', 'ширину\nокна');
    const { version } = await answers.frame('s1');
    expect((await answers.press({ id: 's1', version, picks: [{ n: 1, letter: 'a' }], notes })).body.result).toBe('sent');
    expect(sent).toEqual([[42, expected, true], [42, '\r', false]]);
  });

  it('прокрученная сверху вставка agy с совпавшим хвостом жмёт Enter', async () => {
    const { answers, world, sent } = agySetup();
    Object.assign(world.found.alpha, { choices: null, turnAt: 200.1, summary: 'Готово' });
    world.rows[0].agentAsks = false;
    world.onSend = (t) => {
      if (t !== '\r') world.screen = () => scrolledAgyScreen(LINE);
      else world.screen = (box) => agyScreen(box, LINE);
    };
    const { version } = await answers.frame('s1');
    expect((await answers.press({ id: 's1', version, picks: [], notes: fullAgyNotes })).body.result).toBe('sent');
    expect(sent).toEqual([[42, fullAgyNotes, true], [42, '\r', false]]);
  });

  it('прокрученная снизу вставка agy (↓ 3 more lines) возвращает unclear без Enter', async () => {
    const { answers, world, sent } = agySetup();
    Object.assign(world.found.alpha, { choices: null, turnAt: 200.1, summary: 'Готово' });
    world.rows[0].agentAsks = false;
    const bottomScrolled = scrolledAgyScreen(LINE).replace(
      '  в плашку или нет\n\u001b[38;5;23m─',
      '  \u001b[38;5;246m↓ 3 more lines\u001b[39m\n\u001b[38;5;23m─',
    );
    world.onSend = () => { world.screen = () => bottomScrolled; };
    const { version } = await answers.frame('s1');
    const response = await answers.press({ id: 's1', version, picks: [], notes: fullAgyNotes });
    expect(response.body.result).toBe('unclear');
    expect(response.body.frame.waiting.some((s) => s.id === 's1')).toBe(false);
    expect(sent).toEqual([[42, fullAgyNotes, true]]);
  });

  it('прокрученная вставка agy, застрявшая после Enter, возвращает unclear с в поле ввода текст', async () => {
    const { answers, world, sent, logs } = agySetup();
    Object.assign(world.found.alpha, { choices: null, turnAt: 200.1, summary: 'Готово' });
    world.rows[0].agentAsks = false;
    world.enterKept = true;
    world.onSend = (t) => {
      if (t !== '\r') world.screen = () => scrolledAgyScreen(LINE);
    };
    const { version } = await answers.frame('s1');
    const response = await answers.press({ id: 's1', version, picks: [], notes: fullAgyNotes });
    expect(response.body.result).toBe('unclear');
    expect(logs.some((l) => l.includes('в поле ввода текст'))).toBe(true);
    expect(sent).toEqual([[42, fullAgyNotes, true], [42, '\r', false]]);
  });

  it('свёрнутая плашка [Pasted text #N +M lines] в agy 1.6.5 жмёт Enter при точном числе строк и отказывает при несовпадении', async () => {
    const { answers, world, sent } = agySetup();
    Object.assign(world.found.alpha, { choices: null, turnAt: 200.1, summary: 'Готово' });
    world.rows[0].agentAsks = false;
    const text14 = Array.from({ length: 14 }, (_, i) => `Строка ${i + 1}`).join('\n');
    world.onSend = (t) => {
      world.screen = (box) => agyScreen(t !== '\r' ? '[Pasted text #2 +14 lines]' : box, LINE);
    };
    const f1 = await answers.frame('s1');
    expect((await answers.press({ id: 's1', version: f1.version, picks: [], notes: text14 })).body.result).toBe('sent');
    expect(sent).toEqual([[42, text14, true], [42, '\r', false]]);

    const { answers: a2, world: w2, sent: s2 } = agySetup();
    Object.assign(w2.found.alpha, { choices: null, turnAt: 200.1, summary: 'Готово' });
    w2.rows[0].agentAsks = false;
    w2.onSend = () => {
      w2.screen = () => agyScreen('[Pasted text #6 +13 lines]', LINE);
    };
    const f2 = await a2.frame('s1');
    const r2 = await a2.press({ id: 's1', version: f2.version, picks: [], notes: text14 });
    expect(r2.body.result).toBe('unclear');
    expect(s2).toEqual([[42, text14, true]]);
  });
});

describe('createSessionAnswers: кадр', () => {
  it('кадр choices с текстами из asked.json и waiting самой давней первой', async () => {
    const { answers } = setup();
    const frame = await answers.frame('s1');
    expect(frame).toEqual({
      version: expect.any(String), id: 's1', name: 'alpha', state: 'review', at: 200, kind: 'choices', notesOk: true, compactOk: true, history: null,
      questions: [
        { n: 1, text: 'Поставить обход?', options: [{ letter: 'a', text: 'Да (рекомендую)' }, { letter: 'b', text: 'Нет' }], recommended: 'a' },
        {
          n: 2, text: 'Куда класть ноту?',
          options: [{ letter: 'a', text: 'Notes' }, { letter: 'b', text: 'Notes/2026' }, { letter: 'c', text: 'Inbox' }],
          recommended: null,
        },
      ],
      waiting: [{ id: 's2', name: 'beta' }, { id: 's1', name: 'alpha' }],
    });
  });

  it('кадр без asked.json — textMissing и буквы без текстов', async () => {
    const { answers, world } = setup();
    world.asked = {};
    const frame = await answers.frame('s1');
    expect(frame.textMissing).toBe(true);
    expect(frame.questions[0]).toEqual({
      n: 1, text: null, options: [{ letter: 'a', text: null }, { letter: 'b', text: null }], recommended: null,
    });
  });

  it('кривые тексты asked.json не доходят до кадра', async () => {
    const { answers, world } = setup();
    world.asked = { c1: { questions: [{ n: 1, text: 5, options: { a: { x: 1 }, b: 'Нет' }, recommended: 'z' }] } };
    const frame = await answers.frame('s1');
    expect(frame.textMissing).toBeUndefined();
    expect(frame.questions[0]).toEqual({
      n: 1, text: null, options: [{ letter: 'a', text: null }, { letter: 'b', text: 'Нет' }], recommended: null,
    });
    expect(frame.questions[1].text).toBeNull();
  });

  it('message из asked.json — в кадре choices; смена только message — новая версия', async () => {
    const { answers, world } = setup();
    const bare = await answers.frame('s1');
    expect('message' in bare).toBe(false);
    world.asked = { c1: { ...ASKED.c1, message: 'Полный текст хода' } };
    const withText = await answers.frame('s1');
    expect(withText.message).toBe('Полный текст хода');
    expect(withText.version).not.toBe(bare.version);
    expect((await answers.frame('s1')).version).toBe(withText.version);
    world.asked = { c1: { ...ASKED.c1, message: 'Другой текст' } };
    const changed = await answers.frame('s1');
    expect(changed.message).toBe('Другой текст');
    expect(changed.version).not.toBe(withText.version);
    // Та же сессия ушла в диалог — текста хода в кадре нет.
    world.found.alpha = {
      sessionId: 's1', title: 'alpha', state: 'active', choices: null, question: true, questionText: 'Какой фрукт выбрать для теста?',
    };
    world.screens[42] = DIALOG;
    const dialog = await answers.frame('s1');
    expect(dialog.kind).toBe('dialog');
    expect('message' in dialog).toBe(false);
  });

  it('без id — самая давняя ждущая; ждущих нет — none «никто не ждёт»', async () => {
    const { answers, world } = setup();
    expect((await answers.frame()).id).toBe('s2');
    world.rows = world.rows.map((r) => ({ ...r, agentSeen: true }));
    expect(await answers.frame()).toEqual({
      version: expect.any(String), id: null, name: '', state: '', at: 0, kind: 'none', reason: 'никто не ждёт', waiting: [],
    });
  });

  it('waiting — с вопросом: готовая без окна и разрешение не в списке', async () => {
    const { answers, world } = setup();
    world.rows.push(
      row('s3', 'gamma', 30, { agentAsks: false }),
      row('s4', 'delta', 40, { agentAsks: false, agentState: 'question', agentQuestionOpen: false }),
      row('s5', 'eps', 50, { agentAsks: false, agentState: 'active', agentQuestionOpen: true, lastActivity: 50 }),
    );
    world.windows[50] = { path: WEZ, processId: 46, title: 'eps' };
    world.found.eps = { sessionId: 's5', title: 'eps', state: 'active', choices: null, question: true, questionText: 'Какой фрукт выбрать для теста?' };
    world.screens[46] = DIALOG;
    world.paneTitles[46] = '✳ eps';
    expect((await answers.frame('s1')).waiting.map((w) => w.id)).toEqual(['s5', 's2', 's1']);
  });

  it('просмотренную с вопросом можно открыть по id, в waiting её нет', async () => {
    const { answers, world } = setup();
    world.rows[0].agentSeen = true;
    const frame = await answers.frame('s1');
    expect(frame.kind).toBe('choices');
    expect(frame.waiting.map((w) => w.id)).toEqual(['s2']);
  });

  it('диалог разрешения и multiSelect — none с причиной', async () => {
    const { answers, world } = setup();
    world.found.alpha = { sessionId: 's1', title: 'alpha', state: 'question', choices: null, questionText: '' };
    expect(await answers.frame('s1')).toMatchObject({ kind: 'none', reason: 'диалог разрешения не поддерживается' });
    world.found.alpha = { ...world.found.alpha, question: true, questionText: 'Какие цвета выбрать для теста?' };
    world.screens[42] = MULTI;
    expect(await answers.frame('s1')).toMatchObject({
      kind: 'none', reason: 'диалог с несколькими ответами не поддерживается',
    });
  });

  it('кадр dialog: вопрос из state.json, пункты с экрана', async () => {
    const { answers, world } = setup();
    world.found.alpha = {
      sessionId: 's1', title: 'alpha', state: 'active', choices: null, question: true, questionText: 'Какой фрукт выбрать для теста?',
    };
    world.screens[42] = DIALOG;
    const frame = await answers.frame('s1');
    expect(frame).toMatchObject({
      kind: 'dialog',
      dialog: {
        question: 'Какой фрукт выбрать для теста?',
        // Свой текст и «Chat about this» вопрос не отвечают — их в кадре нет.
        options: [{ n: 1, text: 'Яблоко' }, { n: 2, text: 'Груша' }, { n: 3, text: 'Слива' }],
      },
    });
    expect(frame.questions).toBeUndefined();
  });

  it('работает, нет вопросов, окна нет, не WezTerm, в окне другая сессия', async () => {
    const { answers, world } = setup();
    world.found.alpha = { ...world.found.alpha, state: 'active', choices: null };
    expect(await answers.frame('s1')).toMatchObject({ kind: 'none', reason: 'агент работает', notesOk: true });
    world.found.alpha = { ...world.found.alpha, state: 'idle' };
    world.rows[0].agentState = 'idle'; // idle без уведомления — не готовая (кадр review)
    expect((await answers.frame('s1')).reason).toBe('нет вопросов');
    expect((await answers.frame('nope')).reason).toBe('окна нет');
    world.windows[10].path = 'C:\\Windows\\notepad.exe';
    expect((await answers.frame('s1')).reason).toBe('не WezTerm');
    world.windows[10].path = WEZ;
    world.found.alpha = { ...world.found.beta };
    expect((await answers.frame('s1')).reason).toBe('окна нет');
  });

  it('метки на экране нет, тёзки нет — кадр choices без обхода окон; поле не пустое — none', async () => {
    const { answers, world, winMan } = setup();
    world.screens[42] = choicesScreen('', 'Совсем другой текст');
    expect(await answers.frame('s1')).toMatchObject({ kind: 'choices', questions: [{ n: 1 }, { n: 2 }] });
    expect(winMan.getVisibleWindowIds).not.toHaveBeenCalled();
    world.screens[42] = choicesScreen('начал печатать');
    expect((await answers.frame('s1')).reason).toBe('поле ввода не пустое');
  });

  it('версия не меняется без смены содержимого и меняется после принятого нажатия', async () => {
    const { answers, world } = setup();
    const a = await answers.frame('s1');
    world.time += 1000;
    world.rows[0].lastActivity = 300; // время и waiting в версию не входят
    world.rows[1].agentSeen = true;
    const b = await answers.frame('s1');
    expect(b.version).toBe(a.version);
    world.found.alpha = { ...world.found.alpha, choices: choices('c9') };
    world.asked.c9 = ASKED.c1;
    const c = await answers.frame('s1');
    expect(c.version).not.toBe(a.version);
    world.found.alpha = { ...world.found.alpha, choices: choices('c1') };
    const d = await answers.frame('s1');
    const res = await answers.press({ id: 's1', version: d.version, picks: [{ n: 1, letter: 'a' }] });
    expect(res.status).toBe(200);
    expect(res.body.frame.version).not.toBe(d.version);
  });

  it('свой кадр без id тоже с версией: none «никто не ждёт» по устаревшей — 409', async () => {
    const { answers, world } = setup();
    world.rows = [];
    const frame = await answers.frame();
    const res = await answers.press({ id: 's1', version: frame.version, picks: [{ n: 1, letter: 'a' }] });
    expect(res.status).toBe(409);
  });
});

describe('createSessionAnswers: версия кадра переживает перезапуск службы', () => {
  const picks = [{ n: 1, letter: 'a' }, { n: 2, letter: 'b' }];
  const FRUIT = 'Какой фрукт выбрать для теста?';
  const cases = {
    choices: [() => {}, { picks }, [[42, '1a 2b', true], [42, '\r', false]]],
    dialog: [(world) => {
      world.found.alpha = { sessionId: 's1', title: 'alpha', state: 'active', choices: null, question: true, questionText: FRUIT };
      world.screens[42] = DIALOG;
      world.onSend = () => { world.screens[42] = choicesScreen(''); };
    }, { picks: [{ option: 2 }] }, [[42, '2', false]]],
    review: [(world) => {
      Object.assign(world.found.alpha, { choices: null, turnAt: 500, summary: 'Готово.' });
      world.rows[0].agentAsks = false;
      world.screens[42] = choicesScreen('', 'Готово.');
    }, { picks: [], notes: 'дальше' }, [[42, 'дальше', true], [42, '\r', false]]],
  };

  it.each(Object.keys(cases))('%s: ответ по кадру прошлого экземпляра уходит', async (kind) => {
    const { answers, restart, world, sent } = setup({ readAnswer: () => null });
    const [prepare, body, typed] = cases[kind];
    prepare(world);
    const frame = await answers.frame('s1');
    expect(frame.kind).toBe(kind);
    const res = await restart().press({ id: 's1', version: frame.version, ...body });
    expect(res).toMatchObject({ status: 200, body: { result: 'sent' } });
    expect(sent).toEqual(typed);
  });

  it('вопрос сменился — 409 с новым кадром и строкой в логе без текста ответа, ничего не напечатано', async () => {
    const { answers, restart, world, sent, logs } = setup();
    const { version } = await answers.frame('s1');
    world.found.alpha = { ...world.found.alpha, choices: choices('c9') };
    world.asked.c9 = ASKED.c1;
    const res = await restart().press({ id: 's1', version, picks, notes: 'секретная приписка' });
    expect(res).toMatchObject({ status: 409, body: { error: 'stale', frame: { kind: 'choices' } } });
    expect(res.body.frame.version).not.toBe(version);
    expect(sent).toEqual([]);
    expect(logs).toContain('warn: session-answers: alpha (s1): ответ — отказ, версия кадра устарела');
    expect(logs.join()).not.toContain('секретная');
  });

  it('погашенная версия второй раз не принимается, хотя содержимое то же', async () => {
    const { answers, restart, world, sent, logs } = setup();
    const { version } = await answers.frame('s1');
    const fresh = restart();
    // Кадр собран при пустом поле, а к печати в нём черновик: refused, версия сгорела.
    let reads = 0;
    world.onGetText = () => { world.screens[42] = choicesScreen(++reads === 1 ? '' : 'черновик'); };
    expect((await fresh.press({ id: 's1', version, picks })).body.result).toBe('refused');
    world.onGetText = null;
    world.screens[42] = choicesScreen('');
    const next = await fresh.frame('s1');
    expect(next).toMatchObject({ kind: 'choices' });
    expect(next.version).not.toBe(version);
    const again = await fresh.press({ id: 's1', version, picks });
    expect(again.status).toBe(409);
    expect(sent).toEqual([]);
    expect(logs).toContain('warn: session-answers: alpha (s1): ответ — отказ, версия кадра уже использована');
    expect((await fresh.press({ id: 's1', version: again.body.frame.version, picks })).body.result).toBe('sent');
  });

  it('два одновременных нажатия после перезапуска — напечатано один раз', async () => {
    const { answers, restart, sent } = setup();
    const { version } = await answers.frame('s1');
    const fresh = restart();
    const body = { id: 's1', version, picks };
    const [a, b] = await Promise.all([fresh.press(body), fresh.press(body)]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    expect(sent).toEqual([[42, '1a 2b', true], [42, '\r', false]]);
  });

  it('review → idle у вопросов — версия та же', async () => {
    const { answers, world } = setup();
    const before = await answers.frame('s1');
    world.found.alpha = { ...world.found.alpha, state: 'idle' };
    const after = await answers.frame('s1');
    expect(after).toMatchObject({ state: 'idle', version: before.version });
  });

  it.each([
    ['notes у диалога', 'dialog', { picks: [{ option: 1 }], notes: 'и ещё' }],
    ['/команда без allowCommands', 'choices', { picks: [], notes: '/clear' }],
    ['пара не из кадра', 'choices', { picks: [{ n: 1, letter: 'z' }] }],
  ])('после перезапуска тело проверяется так же строго: %s — 400', async (_name, kind, body) => {
    const { answers, restart, world, sent } = setup();
    cases[kind][0](world);
    const { version } = await answers.frame('s1');
    expect((await restart().press({ id: 's1', version, ...body })).status).toBe(400);
    expect(sent).toEqual([]);
  });
});

describe('createSessionAnswers: нажатие', () => {
  it('press choices печатает «1a 2b» вставкой и Enter после появления в поле', async () => {
    const { answers, sent, logs } = setup();
    const { version } = await answers.frame('s1');
    const res = await answers.press({ id: 's1', version, picks: [{ n: 2, letter: 'b' }, { n: 1, letter: 'a' }] });
    expect(res.status).toBe(200);
    expect(res.body.result).toBe('sent');
    expect(sent).toEqual([[42, '1a 2b', true], [42, '\r', false]]);
    expect(logs.some((l) => l.startsWith('info: session-answers:') && l.includes('s1') && l.includes('1a 2b') && l.includes('sent'))).toBe(true);
  });

  it('выбор с auto: true печатается с «!»: «1a! 2b», метка видна и в логе', async () => {
    const { answers, sent, logs } = setup();
    const { version } = await answers.frame('s1');
    const res = await answers.press({ id: 's1', version, picks: [{ n: 2, letter: 'b' }, { n: 1, letter: 'a', auto: true }] });
    expect(res.body.result).toBe('sent');
    expect(sent).toEqual([[42, '1a! 2b', true], [42, '\r', false]]);
    expect(logs.some((l) => l.includes('1a! 2b'))).toBe(true);
  });

  it.each([false, 'true', 1, null])('auto: %j — не метка', async (auto) => {
    const { answers, sent } = setup();
    const { version } = await answers.frame('s1');
    await answers.press({ id: 's1', version, picks: [{ n: 1, letter: 'a', auto }] });
    expect(sent[0]).toEqual([42, '1a', true]);
  });

  it('в поле нет «!» из напечатанного — unclear, Enter не нажат', async () => {
    const { answers, world, sent } = setup();
    world.pasteShows = (text) => text.replace('!', '');
    const { version } = await answers.frame('s1');
    const res = await answers.press({ id: 's1', version, picks: [{ n: 1, letter: 'a', auto: true }] });
    expect(res.body.result).toBe('unclear');
    expect(sent).toEqual([[42, '1a!', true]]);
  });

  it('после отправки кадр той же сессии — none, пока хук не сменил ответ: второй раз не печатается', async () => {
    const { answers, sent, world } = setup();
    const { version } = await answers.frame('s1');
    const res = await answers.press({ id: 's1', version, picks: [{ n: 1, letter: 'a' }] });
    expect(res.body.frame).toMatchObject({ kind: 'none', reason: 'ответ отправлен' });
    world.time += REPLY_HOLD_MS * 10;
    const again = await answers.frame('s1');
    expect(again.kind).toBe('none');
    const second = await answers.press({ id: 's1', version: again.version, picks: [{ n: 1, letter: 'a' }] });
    expect(second.body.result).toBe('refused');
    expect(sent).toHaveLength(2);
    world.found.alpha = { ...world.found.alpha, choices: choices('c7') };
    expect((await answers.frame('s1')).kind).toBe('choices');
  });

  it('отвеченная сессия выпадает из waiting на 3 с', async () => {
    const { answers, world } = setup();
    const { version } = await answers.frame('s2');
    await answers.press({ id: 's2', version, picks: [{ n: 1, letter: 'a' }] });
    expect((await answers.frame('s1')).waiting.map((w) => w.id)).toEqual(['s1']);
    expect((await answers.frame()).id).toBe('s1');
    world.time += REPLY_HOLD_MS;
    expect((await answers.frame('s1')).waiting.map((w) => w.id)).toEqual(['s2', 's1']);
  });

  it('press по старой версии — 409 с новым кадром, ничего не напечатано', async () => {
    const { answers, world, sent } = setup();
    const { version } = await answers.frame('s1');
    // Новый ответ агента, пикер кадр не перечитывал.
    world.fresh.alpha = { ...world.found.alpha, choices: choices('c9') };
    world.found.alpha = world.fresh.alpha;
    world.asked.c9 = ASKED.c1;
    const res = await answers.press({ id: 's1', version, picks: [{ n: 1, letter: 'a' }] });
    expect(res.status).toBe(409);
    expect(res.body.error).toBe('stale');
    expect(res.body.frame.kind).toBe('choices');
    expect(res.body.frame.version).not.toBe(version);
    expect(sent).toEqual([]);
  });

  it('двойное нажатие по одной версии — второе 409, напечатано один раз', async () => {
    const { answers, sent } = setup();
    const { version } = await answers.frame('s1');
    const body = { id: 's1', version, picks: [{ n: 1, letter: 'a' }] };
    const [a, b] = await Promise.all([answers.press(body), answers.press(body)]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    expect(sent.filter(([, text]) => text === '1a')).toHaveLength(1);
  });

  it('поле ввода не пустое — refused, ничего не напечатано', async () => {
    const { answers, world, sent } = setup();
    const { version } = await answers.frame('s1');
    world.screens[42] = choicesScreen('начал печатать');
    const res = await answers.press({ id: 's1', version, picks: [{ n: 1, letter: 'a' }] });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ result: 'refused', reason: 'поле ввода не пустое' });
    expect(res.body.frame).toMatchObject({ kind: 'none', reason: 'поле ввода не пустое' });
    expect(sent).toEqual([]);
  });

  it('тёзка: в окне другая сессия — refused', async () => {
    const { answers, world, sent } = setup();
    const { version } = await answers.frame('s1');
    // Окно сессии s1 теперь сопоставлено тёзке с тем же заголовком.
    world.fresh.alpha = { ...world.found.alpha, sessionId: 's-twin' };
    const res = await answers.press({ id: 's1', version, picks: [{ n: 1, letter: 'a' }] });
    expect(res.body).toMatchObject({ result: 'refused', reason: 'в окне другая сессия' });
    expect(sent).toEqual([]);
  });

  it('тёзка: панель окна с чужим заголовком — refused', async () => {
    const { answers, world, sent } = setup();
    const { version } = await answers.frame('s1');
    world.paneTitles[42] = '✳ alpha-2';
    const res = await answers.press({ id: 's1', version, picks: [{ n: 1, letter: 'a' }] });
    expect(res.body.result).toBe('refused');
    expect(sent).toEqual([]);
  });

  describe('метки на экране нет (ответ уехал за прокрутку)', () => {
    const picks = [{ n: 1, letter: 'a' }];
    const NAMESAKE = 'у сессии есть тёзка, окно не однозначно';
    // Кадр собран, пока ответ был виден; к нажатию уехал.
    async function scrolledAway() {
      const ctx = setup();
      const { version } = await ctx.answers.frame('s1');
      ctx.world.screen = (box) => choicesScreen(box, 'Совсем другой текст');
      ctx.world.screens[42] = ctx.world.screen('');
      return { ...ctx, press: () => ctx.answers.press({ id: 's1', version, picks }) };
    }

    it('ответ уходит: «1a» и Enter', async () => {
      const { press, sent } = await scrolledAway();
      expect((await press()).body.result).toBe('sent');
      expect(sent).toEqual([[42, '1a', true], [42, '\r', false]]);
    });

    it('есть сессия-тёзка — refused, и кадр none', async () => {
      const { press, answers, world, sent } = await scrolledAway();
      world.rows.push(row('s-twin', 'alpha', 30, { agentAsks: false }));
      expect((await press()).body).toMatchObject({ result: 'refused', reason: NAMESAKE });
      expect(await answers.frame('s1')).toMatchObject({ kind: 'none', reason: NAMESAKE });
      expect(sent).toEqual([]);
    });

    it('второе окно терминала с тем же заголовком — кадр есть, нажатие refused', async () => {
      const { press, answers, world, sent } = await scrolledAway();
      world.windows[30] = { path: WEZ, processId: 44, title: 'alpha' };
      expect((await answers.frame('s1')).kind).toBe('choices');
      expect((await press()).body).toMatchObject({ result: 'refused', reason: NAMESAKE });
      expect(sent).toEqual([]);
    });

    it('окно сессии сменилось после кадра — refused', async () => {
      const { press, world, sent } = await scrolledAway();
      world.windows[30] = world.windows[10];
      delete world.windows[10];
      world.rows[0].windowId = 30;
      expect((await press()).body).toMatchObject({ result: 'refused', reason: 'окно сессии сменилось' });
      expect(sent).toEqual([]);
    });

    it('поле ввода не пустое — refused', async () => {
      const { press, world, sent } = await scrolledAway();
      world.screens[42] = world.screen('начал печатать');
      expect((await press()).body).toMatchObject({ result: 'refused', reason: 'поле ввода не пустое' });
      expect(sent).toEqual([]);
    });

    it('choices.id сменился — 409', async () => {
      const { press, world, sent } = await scrolledAway();
      world.found.alpha = { ...world.found.alpha, choices: choices('c9') };
      world.asked.c9 = ASKED.c1;
      expect((await press()).status).toBe(409);
      expect(sent).toEqual([]);
    });
  });

  it('отправленный ответ ставит сессии «просмотрено», отказ — нет', async () => {
    const markSeen = vi.fn(async () => {});
    const { answers, world } = setup({ markSeen });
    const picks = [{ n: 1, letter: 'a' }];
    world.screens[42] = choicesScreen('чужой текст');
    const busyBox = await answers.press({ id: 's1', version: (await answers.frame('s1')).version, picks });
    expect(busyBox.body.result).toBe('refused');
    expect(markSeen).not.toHaveBeenCalled();
    world.screens[42] = choicesScreen('');
    const res = await answers.press({ id: 's1', version: (await answers.frame('s1')).version, picks });
    expect(res.body.result).toBe('sent');
    expect(markSeen.mock.calls).toEqual([['s1']]);
  });

  it('пары, которых нет в кадре, — 400, версия не сгорает', async () => {
    const { answers, sent } = setup();
    const { version } = await answers.frame('s1');
    for (const picks of [[{ n: 3, letter: 'a' }], [{ n: 1, letter: 'c' }], [{ n: 1, letter: 'a' }, { n: 1, letter: 'b' }], [{ option: 1 }]]) {
      const res = await answers.press({ id: 's1', version, picks });
      expect(res.status, JSON.stringify(picks)).toBe(400);
    }
    expect((await answers.press({ id: 's1', version, picks: [{ n: 1, letter: 'a' }] })).status).toBe(200);
    expect(sent[0][1]).toBe('1a');
  });

  it('press dialog печатает цифру без Enter после сверки экрана', async () => {
    const { answers, world, sent } = setup();
    world.found.alpha = {
      sessionId: 's1', title: 'alpha', state: 'active', choices: null, question: true, questionText: 'Какой фрукт выбрать для теста?',
    };
    world.screens[42] = DIALOG;
    world.onSend = () => { world.screens[42] = choicesScreen(''); world.found.alpha = { ...world.found.alpha, state: 'active', question: false, questionText: '' }; };
    const { version } = await answers.frame('s1');
    const res = await answers.press({ id: 's1', version, picks: [{ option: 2 }] });
    expect(res.body.result).toBe('sent');
    expect(sent).toEqual([[42, '2', false]]);
    expect(res.body.frame).toMatchObject({ kind: 'none', reason: 'агент работает', notesOk: true });
  });

  it('AskUserQuestion с двумя вопросами: после цифры на первом — кадр dialog со вторым, не «ответ отправлен»', async () => {
    const markSeen = vi.fn(async () => {});
    const { answers, world, sent } = setup({ markSeen });
    // Хук держит в state.json текст первого вопроса, пока вызов не закрыт.
    world.found.alpha = {
      sessionId: 's1', title: 'alpha', state: 'active', choices: null, question: true, questionText: 'Какой фрукт выбрать для теста?',
    };
    world.screens[42] = DIALOG;
    const second = DIALOG.replace('☐ Фрукт', '☒ Фрукт  ☐ Цвет').replace('Какой фрукт выбрать для теста?', 'Какой цвет кнопки?')
      .replace('Яблоко', 'Красный').replace('Груша', 'Синий').replace('Слива', 'Белый');
    world.onSend = () => { world.onSend = null; world.screens[42] = second; };
    const { version } = await answers.frame('s1');
    const res = await answers.press({ id: 's1', version, picks: [{ option: 1 }] });
    expect(res.body.result).toBe('sent');
    expect(res.body.frame).toMatchObject({
      kind: 'dialog',
      dialog: { question: 'Какой цвет кнопки?', options: [{ n: 1, text: 'Красный' }, { n: 2, text: 'Синий' }, { n: 3, text: 'Белый' }] },
    });
    // Второй вопрос ещё ждёт: «просмотрено» — только после последнего.
    expect(markSeen).not.toHaveBeenCalled();
    // Второй вопрос отвечается по версии из ответа.
    world.onSend = () => { world.onSend = null; world.screens[42] = choicesScreen(''); };
    const next = await answers.press({ id: 's1', version: res.body.frame.version, picks: [{ option: 2 }] });
    expect(next.body.result).toBe('sent');
    expect(markSeen.mock.calls).toEqual([['s1']]);
    expect(sent).toEqual([[42, '1', false], [42, '2', false]]);
  });

  it('press dialog: на экране другой диалог — refused; два пункта — 400', async () => {
    const { answers, world, sent } = setup();
    world.found.alpha = {
      sessionId: 's1', title: 'alpha', state: 'active', choices: null, question: true, questionText: 'Какой фрукт выбрать для теста?',
    };
    world.screens[42] = DIALOG;
    const { version } = await answers.frame('s1');
    expect((await answers.press({ id: 's1', version, picks: [{ option: 1 }, { option: 2 }] })).status).toBe(400);
    expect((await answers.press({ id: 's1', version, picks: [{ option: 9 }] })).status).toBe(400);
    // «Type something.» и «Chat about this» не отвечают на вопрос.
    expect((await answers.press({ id: 's1', version, picks: [{ option: 4 }] })).status).toBe(400);
    expect((await answers.press({ id: 's1', version, picks: [{ option: 5 }] })).status).toBe(400);
    world.screens[42] = DIALOG.replace('Груша', 'Персик');
    const res = await answers.press({ id: 's1', version, picks: [{ option: 2 }] });
    expect(res.body).toMatchObject({ result: 'refused', reason: 'на экране не тот диалог' });
    expect(sent).toEqual([]);
  });

  it('второй press во время печати — refused «идёт другая отправка»', async () => {
    const { answers, world, sent } = setup();
    const one = await answers.frame('s1');
    const two = await answers.frame('s2');
    let second;
    world.onSend = async () => {
      world.onSend = null;
      second = await answers.press({ id: 's2', version: two.version, picks: [{ n: 1, letter: 'a' }] });
    };
    const first = await answers.press({ id: 's1', version: one.version, picks: [{ n: 1, letter: 'a' }] });
    expect(first.body.result).toBe('sent');
    expect(second.body).toMatchObject({ result: 'refused', reason: 'идёт другая отправка' });
    expect(sent.map(([pid]) => pid)).toEqual([42, 42]);
  });

  it('send упал без ясности — unclear, без повтора', async () => {
    const { answers, world, sent } = setup();
    world.sendResult = () => ({ ok: false, unknown: true, reason: 'нет ответа за 2000 мс' });
    const { version } = await answers.frame('s1');
    const res = await answers.press({ id: 's1', version, picks: [{ n: 1, letter: 'a' }] });
    expect(res.body.result).toBe('unclear');
    expect(res.body.reason).toEqual(expect.any(String));
    expect(sent).toHaveLength(1);
  });

  it('send не запустился — refused, ничего не ушло', async () => {
    const { answers, world } = setup();
    world.sendResult = () => ({ ok: false, unknown: false, reason: 'нет сокета' });
    const { version } = await answers.frame('s1');
    const res = await answers.press({ id: 's1', version, picks: [{ n: 1, letter: 'a' }] });
    expect(res.body.result).toBe('refused');
  });

  it('пока ответ ложился в поле, пришёл новый ответ агента — unclear, Enter не нажат', async () => {
    const { answers, world, sent } = setup();
    const { version } = await answers.frame('s1');
    world.onSend = () => { world.onSend = null; world.fresh.alpha = { ...world.found.alpha, choices: choices('c9') }; };
    const res = await answers.press({ id: 's1', version, picks: [{ n: 1, letter: 'a' }] });
    expect(res.body.result).toBe('unclear');
    expect(sent.map(([, t]) => t)).toEqual(['1a']);
  });

  it('текст не лёг в поле за срок — unclear, Enter не нажат', async () => {
    const { answers, world, sent } = setup();
    world.lands = false;
    const { version } = await answers.frame('s1');
    const res = await answers.press({ id: 's1', version, picks: [{ n: 1, letter: 'a' }] });
    expect(res.body.result).toBe('unclear');
    expect(sent.map(([, t]) => t)).toEqual(['1a']);
  });
});

describe('createSessionAnswers: ревью codex, раунд 1', () => {
  const dialogFound = { sessionId: 's1', title: 'alpha', state: 'active', choices: null, question: true, questionText: 'Какой фрукт выбрать для теста?' };

  it('пока читался экран, пришёл новый ответ — 409, ничего не напечатано', async () => {
    const { answers, world, sent } = setup();
    const { version } = await answers.frame('s1');
    world.asked.c9 = ASKED.c1;
    world.onGetText = () => { world.onGetText = null; world.fresh.alpha = { ...world.found.alpha, choices: choices('c9') }; };
    const res = await answers.press({ id: 's1', version, picks: [{ n: 1, letter: 'a' }] });
    expect(res.status).toBe(409);
    expect(sent).toEqual([]);
  });

  it('пока читался экран диалога, агент закрыл вопрос — ничего не напечатано', async () => {
    const { answers, world, sent } = setup();
    world.found.alpha = dialogFound;
    world.screens[42] = DIALOG;
    const { version } = await answers.frame('s1');
    world.onGetText = () => { world.onGetText = null; world.fresh.alpha = { ...dialogFound, question: false, questionText: '' }; };
    const res = await answers.press({ id: 's1', version, picks: [{ option: 1 }] });
    expect(res.status).toBe(409);
    expect(sent).toEqual([]);
  });

  it('медленный старый кадр не перебивает версию нового', async () => {
    const { answers, world } = setup();
    let release;
    const gate = new Promise((r) => { release = r; });
    world.onGetText = async () => { world.onGetText = null; await gate; };
    const slow = answers.frame('s1'); // читает экран с c1 и ждёт
    await new Promise((r) => { setTimeout(r, 0); });
    world.found.alpha = { ...world.found.alpha, choices: choices('c9') };
    world.asked.c9 = ASKED.c1;
    const fast = await answers.frame('s1');
    release();
    await slow;
    const res = await answers.press({ id: 's1', version: fast.version, picks: [{ n: 1, letter: 'a' }] });
    expect(res.status).toBe(200);
    expect(res.body.result).toBe('sent');
  });

  it('у диалога тёзка с тем же заголовком среди открытых — none, окно не однозначно', async () => {
    const { answers, world } = setup();
    world.found.alpha = dialogFound;
    world.screens[42] = DIALOG;
    world.rows.push(row('s-twin', 'alpha', 30, { agentAsks: false }));
    expect(await answers.frame('s1')).toMatchObject({ kind: 'none', reason: 'у сессии есть тёзка, окно не однозначно' });
  });

  it('у вариантов тёзка не мешает: окно сверено меткой ответа', async () => {
    const { answers, world } = setup();
    world.rows.push(row('s-twin', 'alpha', 30, { agentAsks: false }));
    expect((await answers.frame('s1')).kind).toBe('choices');
  });

  it('ждущие не в WezTerm и диалоги, на которые не ответить, — не в waiting; без id — первая из оставшихся', async () => {
    const { answers, world } = setup();
    world.windows[30] = { path: 'C:\\Program Files\\WindowsApps\\WindowsTerminal.exe', processId: 44, title: 'wt' };
    world.rows.push(row('s3', 'wt', 30, { lastActivity: 10 }));
    // Самая давняя WezTerm — с multiSelect: ответить нельзя, берётся следующая.
    world.rows.push(row('s4', 'multi', 40, { lastActivity: 20, agentAsks: false, agentState: 'question', agentQuestionOpen: true }));
    world.windows[40] = { path: WEZ, processId: 45, title: 'multi' };
    world.found.multi = { sessionId: 's4', title: 'multi', state: 'question', choices: null, question: true, questionText: 'Какие цвета выбрать для теста?' };
    world.screens[45] = MULTI;
    world.paneTitles[45] = '✳ multi';
    const frame = await answers.frame();
    expect(frame.waiting.map((w) => w.id)).toEqual(['s2', 's1']);
    expect(frame).toMatchObject({ id: 's2', kind: 'choices' });
    // По id сессия с multiSelect открывается — с причиной.
    expect(await answers.frame('s4')).toMatchObject({ kind: 'none', reason: 'диалог с несколькими ответами не поддерживается' });
  });

  it('без id: ни на одну ждущую ответить нельзя — кадр самой давней с причиной', async () => {
    const { answers, world } = setup();
    world.screens[42] = choicesScreen('печатаю');
    world.screens[43] = choicesScreen('печатаю');
    expect(await answers.frame()).toMatchObject({ id: 's2', kind: 'none', reason: 'поле ввода не пустое' });
  });

  it('после цифры диалог остался на экране — unclear', async () => {
    const { answers, world, sent } = setup();
    world.found.alpha = dialogFound;
    world.screens[42] = DIALOG;
    const { version } = await answers.frame('s1');
    const res = await answers.press({ id: 's1', version, picks: [{ option: 1 }] });
    expect(res.body.result).toBe('unclear');
    expect(sent).toEqual([[42, '1', false]]);
  });
});

describe('createSessionAnswers: includeSeen', () => {
  const withSeen = { includeSeen: true };
  const ids = (frame) => frame.waiting.map((w) => w.id);
  const picks = [{ n: 1, letter: 'a' }];

  it('просмотренная с вариантами в waiting только с флагом', async () => {
    const { answers, world } = setup();
    world.rows[0].agentSeen = true;
    expect(ids(await answers.frame('s1'))).toEqual(['s2']);
    expect(ids(await answers.frame('s1', withSeen))).toEqual(['s2', 's1']);
  });

  it('тихий ход с вариантами и просмотренным громким итогом — только с флагом', async () => {
    const { answers, world } = setup();
    world.rows[0].agentQuiet = true; // окно после тихого хода не открывали, громкий итог видели
    expect(ids(await answers.frame('s1'))).toEqual(['s2']);
    expect(ids(await answers.frame('s1', withSeen))).toEqual(['s2', 's1']);
  });

  it('просмотренный диалог в waiting только с флагом', async () => {
    const { answers, world } = setup();
    world.rows = [row('s1', 'alpha', 10, { agentSeen: true, agentAsks: false, agentState: 'question', agentQuestionOpen: true })];
    world.found.alpha = {
      sessionId: 's1', title: 'alpha', state: 'question', choices: null, question: true, questionText: 'Какой фрукт выбрать для теста?',
    };
    world.screens[42] = DIALOG;
    expect(await answers.frame()).toMatchObject({ id: null, reason: 'никто не ждёт', waiting: [] });
    expect(await answers.frame(undefined, withSeen)).toMatchObject({ id: 's1', kind: 'dialog', waiting: [{ id: 's1', name: 'alpha' }] });
  });

  it('готовые дети и погашенные с флагом всё равно не в waiting', async () => {
    const { answers, world } = setup({ childIds: () => new Set(['s1']), dimmedIds: () => new Set(['s2']) });
    world.rows.forEach((r) => { r.agentSeen = true; });
    expect(ids(await answers.frame('s1', withSeen))).toEqual([]);
  });

  it('кадр без id с флагом берёт самую давнюю, даже просмотренную; без флага — как прежде', async () => {
    const { answers, world } = setup();
    world.rows[1].agentSeen = true; // beta старше alpha и просмотрена
    const all = await answers.frame(undefined, withSeen);
    expect(all.id).toBe('s2');
    expect(ids(all)).toEqual(['s2', 's1']);
    const plain = await answers.frame();
    expect(plain.id).toBe('s1');
    expect(ids(plain)).toEqual(['s1']);
  });

  // Нажатие по s1, пока s2 просмотрена: по `waiting` ответа пикер идёт дальше.
  it.each([
    ['sent', 200, 'sent', ['s2'], () => {}],
    ['refused после проверки экрана', 200, 'refused', ['s2', 's1'], ({ world }) => { world.screens[42] = choicesScreen('печатаю'); }],
    ['unclear', 200, 'unclear', ['s2', 's1'], ({ world }) => { world.sendResult = () => ({ ok: false, unknown: true, reason: 'x' }); }],
    ['409 по старой версии', 409, undefined, ['s2', 's1'], null],
  ])('кадр в ответе press учитывает флаг: %s', async (_name, status, result, expected, arrange) => {
    for (const includeSeen of [true, undefined]) {
      const ctx = setup();
      ctx.world.rows[1].agentSeen = true;
      const { version } = await ctx.answers.frame('s1', { includeSeen });
      arrange?.(ctx);
      const res = await ctx.answers.press({ id: 's1', version: arrange ? version : 'old', picks, includeSeen });
      expect(res.status).toBe(status);
      expect(res.body.result).toBe(result);
      expect(ids(res.body.frame)).toEqual(includeSeen ? expected : expected.filter((id) => id !== 's2'));
    }
  });

  it('refused по кадру none тоже учитывает флаг', async () => {
    const { answers, world } = setup();
    world.rows[1].agentSeen = true;
    world.screens[42] = choicesScreen('печатаю');
    const { version } = await answers.frame('s1', withSeen);
    const res = await answers.press({ id: 's1', version, picks, ...withSeen });
    expect(res.body).toMatchObject({ result: 'refused', reason: 'поле ввода не пустое' });
    expect(ids(res.body.frame)).toEqual(['s2', 's1']);
  });

  it('в теле press флаг — только строгое true', async () => {
    const { answers, world } = setup();
    world.rows[1].agentSeen = true;
    for (const includeSeen of [1, '1', 'true']) {
      const res = await answers.press({ id: 's1', version: 'old', picks, includeSeen });
      expect(ids(res.body.frame), JSON.stringify(includeSeen)).toEqual(['s1']);
    }
  });
});

describe('badPressBody', () => {
  it('нет id, version или picks не непустой массив — причина; правильное тело — null', () => {
    expect(badPressBody(null)).toEqual(expect.any(String));
    expect(badPressBody({ version: 'v', picks: [{ n: 1, letter: 'a' }] })).toEqual(expect.any(String));
    expect(badPressBody({ id: 's', picks: [{ n: 1, letter: 'a' }] })).toEqual(expect.any(String));
    expect(badPressBody({ id: 's', version: 'v', picks: 'x' })).toEqual(expect.any(String));
    expect(badPressBody({ id: 's', version: 'v', picks: [] })).toEqual(expect.any(String));
    expect(badPressBody({ id: 's', version: 'v', picks: [{ n: '1', letter: 'a' }] })).toEqual(expect.any(String));
    expect(badPressBody({ id: 's', version: 'v', picks: [{ n: 1, letter: 'a' }] })).toBeNull();
    expect(badPressBody({ id: 's', version: 'v', picks: [{ option: 1 }] })).toBeNull();
    expect(badPressBody({ id: 's', version: 'v', picks: [{ n: 1, letter: 'a', auto: true }] })).toBeNull();
  });
});

describe('createSessionAnswers: notes', () => {
  const press = async (t, body) => {
    const { version } = await t.answers.frame('s1');
    return t.answers.press({ id: 's1', version, ...body });
  };

  it('picks и notes — одна вставка «1a 2b», пустая строка, notes; затем Enter', async () => {
    const t = setup();
    const res = await press(t, { picks: [{ n: 2, letter: 'b' }, { n: 1, letter: 'a' }], notes: 'кусок - коммент\nвторая' });
    expect(res.body.result).toBe('sent');
    expect(t.sent).toEqual([[42, '1a 2b\n\nкусок - коммент\nвторая', true], [42, '\r', false]]);
  });

  it('пустые picks — печатается одна notes, без ведущих пустых строк', async () => {
    const t = setup();
    const res = await press(t, { picks: [], notes: 'кусок - коммент' });
    expect(res.body.result).toBe('sent');
    expect(t.sent[0]).toEqual([42, 'кусок - коммент', true]);
  });

  it('пустая notes — как без поля', async () => {
    const t = setup();
    await press(t, { picks: [{ n: 1, letter: 'a' }], notes: '' });
    expect(t.sent[0][1]).toBe('1a');
  });

  it('\r\n и \r приводятся к \n, невидимые символы вычищаются', async () => {
    const t = setup();
    await press(t, { picks: [{ n: 1, letter: 'a' }], notes: 'a\r\nb\rc​d­e﻿f' });
    expect(t.sent[0][1]).toBe('1a\n\na\nb\ncdef');
  });

  it('эмодзи с ZWJ и вариантным селектором не трогаются', async () => {
    const t = setup();
    await press(t, { picks: [], notes: 'семья 👨‍👩‍👧 и ❤️' });
    expect(t.sent[0][1]).toBe('семья 👨‍👩‍👧 и ❤️');
  });

  it('свёрнутая вставка: плашка с верным числом строк — sent', async () => {
    const t = setup();
    t.world.pasteShows = (text) => `[Pasted text #7 +${text.split('\n').length - 1} lines]`;
    const res = await press(t, { picks: [{ n: 1, letter: 'a' }], notes: 'a\nb\nc' });
    expect(res.body.result).toBe('sent');
    expect(t.sent.map(([, x]) => x)).toEqual(['1a\n\na\nb\nc', '\r']);
  });

  it('свёрнутая длинная однострочная — плашка без числа строк — sent', async () => {
    const t = setup();
    t.world.pasteShows = () => '[Pasted text #3]';
    const res = await press(t, { picks: [], notes: 'я'.repeat(900) });
    expect(res.body.result).toBe('sent');
  });

  it('плашка с чужим текстом, двумя плашками или не тем числом строк — unclear, Enter не нажат', async () => {
    for (const shows of ['чужое[Pasted text #3 +4 lines]', '[Pasted text #2 +4 lines][Pasted text #3 +4 lines]', '[Pasted text #3 +2 lines]', '[Pasted text #3]']) {
      const t = setup();
      t.world.pasteShows = () => shows;
      const res = await press(t, { picks: [{ n: 1, letter: 'a' }], notes: 'a\nb\nc' });
      expect(res.body.result, shows).toBe('unclear');
      expect(t.sent.map(([, x]) => x), shows).toEqual(['1a\n\na\nb\nc']);
    }
  });

  it('плашка с удвоенным числом строк (CRLF) — unclear: WezTerm на nb переводы не удваивает', async () => {
    const t = setup();
    t.world.pasteShows = () => '[Pasted text #2 +6 lines]';
    expect((await press(t, { picks: [{ n: 1, letter: 'a' }], notes: 'a\nb\nc' })).body.result).toBe('unclear');
  });

  it('плашка на короткий текст, который не сворачивается, — unclear', async () => {
    const t = setup();
    t.world.pasteShows = () => '[Pasted text #3]';
    const res = await press(t, { picks: [{ n: 1, letter: 'a' }] });
    expect(res.body.result).toBe('unclear');
    expect(t.sent.map(([, x]) => x)).toEqual(['1a']);
  });

  it('после Enter экран не прочитан — unclear, вопрос второй раз не печатается', async () => {
    const t = setup();
    let broken = true;
    t.wezterm.getText.mockImplementation(async (pid) => {
      if (broken && t.sent.some(([, x]) => x === '\r')) return { ok: false, reason: 'wezterm упал' };
      return { ok: true, out: t.world.screens[pid] };
    });
    const res = await press(t, { picks: [{ n: 1, letter: 'a' }] });
    expect(res.body.result).toBe('unclear');
    broken = false;
    expect(await t.answers.frame('s1')).toMatchObject({ kind: 'none', reason: 'ответ отправлен' });
  });

  it('Enter съеден (текст остался в поле) — unclear, не sent', async () => {
    const t = setup();
    t.world.enterKept = true;
    const res = await press(t, { picks: [], notes: 'кусок - коммент' });
    expect(res.body.result).toBe('unclear');
  });

  it.each([
    ['notes с `@путь` в конце', [], 'смотри @/tmp/a.png', 'смотри @/tmp/a.png '],
    ['один `@путь`', [], '@/tmp/a.png', '@/tmp/a.png '],
    ['варианты и notes с `@путь` в конце', [{ n: 1, letter: 'a' }], 'вот\n@/tmp/a.png', '1a\n\nвот\n@/tmp/a.png '],
    ['`@путь` в середине', [], 'в @/tmp/a.png ошибка', 'в @/tmp/a.png ошибка'],
    ['адрес почты в конце', [], 'пиши на me@example.com', 'пиши на me@example.com'],
  ])('%s: подсказка файлов не должна съесть Enter', async (_name, picks, notes, text) => {
    for (const vendor of ['claude', 'codex', 'agy']) {
      const t = setup();
      if (vendor !== 'claude') {
        Object.assign(t.world.found.alpha, { vendor, source: vendor === 'codex' ? 'codex-choices' : vendor, turnId: 'c1' });
        t.world.screen = (box) => (vendor === 'codex' ? codexScreen : agyScreen)(box, LINE);
        t.world.screens[42] = t.world.screen('');
      }
      const res = await press(t, { picks, notes });
      expect(res.body.result, vendor).toBe('sent');
      expect(t.sent, vendor).toEqual([[42, text, true], [42, '\r', false]]);
    }
  });

  it('notes в кадре dialog — 400, ничего не напечатано', async () => {
    const t = setup();
    t.world.found.alpha = {
      sessionId: 's1', title: 'alpha', state: 'active', choices: null, question: true, questionText: 'Какой фрукт выбрать для теста?',
    };
    t.world.screens[42] = DIALOG;
    for (const notes of ['x', '\u200b']) {
      const res = await press(t, { picks: [{ option: 2 }], notes });
      expect(res.status, JSON.stringify(notes)).toBe(400);
    }
    expect(t.sent).toEqual([]);
  });

  it('медленный экран: ожидания кончаются к сроку нажатия (6 с), Enter не жмётся после срока', async () => {
    const t = setup();
    t.world.lands = false;
    t.world.onGetText = async () => { t.world.time += 400; };
    const started = t.world.time;
    const res = await press(t, { picks: [], notes: 'кусок - коммент' });
    expect(res.body.result).toBe('unclear');
    expect(t.sent.map(([, x]) => x)).toEqual(['кусок - коммент']);
    // Срок 6000 мс + одно чтение экрана после него.
    expect(t.world.time - started).toBeLessThan(6000 + 400 + 50 + 4 * 400);
  });

  it('вставка показалась в поле через 3 с — sent', async () => {
    const t = setup();
    t.world.lands = false;
    let pastedAt;
    t.world.onSend = (text) => { if (text !== '\r') pastedAt = t.world.time; };
    t.world.onGetText = () => {
      if (t.sent.length === 1 && t.world.time - pastedAt >= 3000) t.world.screens[42] = choicesScreen('1a');
    };
    const res = await press(t, { picks: [{ n: 1, letter: 'a' }] });
    expect(res.body.result).toBe('sent');
    expect(t.sent.map(([, x]) => x)).toEqual(['1a', '\r']);
  });

  it('вставка прочитана в поле уже после срока — Enter не жмётся, unclear', async () => {
    const t = setup();
    let slow = false;
    t.world.onGetText = async () => { if (slow) t.world.time += 6100; };
    t.world.onSend = () => { slow = true; };
    const res = await press(t, { picks: [{ n: 1, letter: 'a' }] });
    expect(res.body.result).toBe('unclear');
    expect(t.sent.map(([, x]) => x)).toEqual(['1a']);
  });

  it('срок вышел, пока уходил Enter, — поле не проверяется, unclear', async () => {
    const t = setup();
    t.world.onSend = (text) => { if (text === '\r') t.world.time += 6100; };
    const res = await press(t, { picks: [{ n: 1, letter: 'a' }] });
    expect(res.body.result).toBe('unclear');
    expect(res.body.reason).toMatch(/Enter нажат/u);
    expect(t.sent.map(([, x]) => x)).toEqual(['1a', '\r']);
  });

  it('кадр choices несёт notesOk: true, dialog и прочие none — нет', async () => {
    const t = setup();
    expect((await t.answers.frame('s1')).notesOk).toBe(true);
    t.world.found.beta = { ...t.world.found.beta, state: 'question', choices: null };
    expect((await t.answers.frame('s2')).notesOk).toBeUndefined();
  });

  it('текст notes не попадает в лог, только длина', async () => {
    const t = setup();
    await press(t, { picks: [{ n: 1, letter: 'a' }], notes: 'секретный кусок' });
    expect(t.logs.some((l) => l.includes('секретный'))).toBe(false);
    expect(t.logs.some((l) => l.includes('1a') && l.includes('sent'))).toBe(true);
  });
});

describe('badPressBody: notes', () => {
  const body = (over) => ({ id: 's', version: 'v', picks: [{ n: 1, letter: 'a' }], ...over });
  it('notes не строка, длиннее 8000, с управляющими — причина', () => {
    expect(badPressBody(body({ notes: 5 }))).toEqual(expect.any(String));
    expect(badPressBody(body({ notes: null }))).toEqual(expect.any(String));
    expect(badPressBody(body({ notes: 'x'.repeat(8001) }))).toEqual(expect.any(String));
    for (const bad of ['a\x1b[201~b', 'a\x07', 'a\x00', 'a\x7f', 'a\x9bb']) {
      expect(badPressBody(body({ notes: bad })), JSON.stringify(bad)).toEqual(expect.any(String));
    }
  });
  it('8000 символов, \t, \n, \r\n — можно', () => {
    expect(badPressBody(body({ notes: 'x'.repeat(8000) }))).toBeNull();
    expect(badPressBody(body({ notes: 'a\tb\nc\r\nd\re' }))).toBeNull();
  });
  it('пустые picks — только с непустой notes', () => {
    expect(badPressBody(body({ picks: [] }))).toEqual(expect.any(String));
    expect(badPressBody(body({ picks: [], notes: ' \n ' }))).toEqual(expect.any(String));
    expect(badPressBody(body({ picks: [], notes: 'x' }))).toBeNull();
  });
  it('пустые picks и notes с ! или / в начале — английская причина: Claude Code примет за команду', () => {
    for (const n of ['!ls - x', '  /clear - x', '\n/model - x', '​!ls']) {
      expect(badPressBody(body({ picks: [], notes: n })), JSON.stringify(n)).toMatch(/^[\x20-\x7e]+$/);
    }
    expect(badPressBody(body({ picks: [], notes: '# x' }))).toBeNull();
    expect(badPressBody(body({ notes: '!ls - x' }))).toBeNull();
  });
});

describe('createSessionAnswers: команды с / (allowCommands)', () => {
  const press = async (t, notes, over = { allowCommands: true }) => {
    const { version } = await t.answers.frame('s1');
    return t.answers.press({ id: 's1', version, picks: [], notes, ...over });
  };

  it('без флага и со строкой вместо булева — 400 с именем настройки, ничего не напечатано', async () => {
    for (const over of [{}, { allowCommands: 'true' }, { allowCommands: 1 }]) {
      const t = setup();
      const res = await press(t, '/context', over);
      expect(res.status, JSON.stringify(over)).toBe(400);
      expect(res.body.error).toContain('"Allow replies starting with /"');
      expect(t.sent).toEqual([]);
    }
  });

  it('`!` с флагом — 400 всегда', async () => {
    for (const notes of ['!ls', '  !rm x', '\u200b!ls']) {
      expect(badPressBody({ id: 's', version: 'v', picks: [], notes, allowCommands: true }), JSON.stringify(notes))
        .toMatch(/shell command/u);
    }
  });

  it('команда без аргументов — одной вставкой и Enter, sent', async () => {
    const t = setup();
    expect((await press(t, '/context')).body.result).toBe('sent');
    expect(t.sent).toEqual([[42, '/context', true], [42, '\r', false]]);
  });

  it.each([
    ['одна строка', '/goal доделать', '/goal доделать'],
    ['перевод строки после имени', '/goal\nдоделать', '/goal доделать'],
  ])('с аргументами (%s): имя клавишами, остальное вставкой, sent', async (_name, notes, box) => {
    const t = setup();
    const typed = [];
    t.world.pasteShows = (text) => { typed.push(text); return `/goal ${text}`; };
    expect((await press(t, notes)).body.result).toBe('sent');
    expect(t.sent).toEqual([[42, '/goal ', false], [42, typed[0], true], [42, '\r', false]]);
    expect(`/goal ${typed[0]}`).toBe(box);
  });

  it('длинные аргументы: за именем плашка — sent; без имени перед плашкой — unclear', async () => {
    for (const [shows, result] of [['/goal [Pasted text #1 +3 lines]', 'sent'], ['[Pasted text #1 +3 lines]', 'unclear']]) {
      const t = setup();
      t.world.pasteShows = () => shows;
      expect((await press(t, '/goal a\nb\nc\nd')).body.result, shows).toBe(result);
    }
  });

  it('вопрос после команды не считается отвеченным, после обычного ответа — считается', async () => {
    for (const [notes, kind] of [['/context', 'choices'], ['ответ', 'none']]) {
      const t = setup();
      await press(t, notes);
      expect((await t.answers.frame('s1')).kind, notes).toBe(kind);
    }
  });

  it('picks и notes с / — обычный ответ: имя клавишами не набирается', async () => {
    const t = setup();
    await press(t, '/context x', { allowCommands: true, picks: [{ n: 1, letter: 'a' }] });
    expect(t.sent).toEqual([[42, '1a\n\n/context x', true], [42, '\r', false]]);
  });

  it.each(['codex', 'agy'])('%s: команда — 400 с английским отказом, ничего не напечатано', async (vendor) => {
    const t = setup();
    Object.assign(t.world.found.alpha, { vendor, source: vendor === 'codex' ? 'codex-choices' : vendor, turnId: 'c1' });
    t.world.screens[42] = (vendor === 'codex' ? codexScreen : agyScreen)('', LINE);
    const res = await press(t, '/compact');
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/^Replies starting with \/ are not supported for (Codex|Antigravity) yet/u);
    expect(t.sent).toEqual([]);
  });
});

describe('createSessionAnswers: compactFirst', () => {
  const PROMPT = 'Ты head demo.\nПрочитай ноту.';
  const COMPACT = [[42, '/compact', true], [42, '\r', false]];
  const UNSENT = '/compact нажат, промпт нет: посмотрите на поле ввода';
  const body = (version, over = {}) => ({ id: 's1', version, picks: [], notes: PROMPT, compactFirst: true, ...over });
  const press = async (t, over, at) => t.answers.press(body((await t.answers.frame('s1', at)).version, { ...at, ...over }));
  const ready = () => {
    const t = setup();
    Object.assign(t.world.found.alpha, { choices: null, turnAt: 180, summary: 'Готово.' });
    t.world.rows[0].agentAsks = false;
    return t;
  };
  const item = { id: 'q0', at: 150, kind: 'questions', ...ASKED.c1 };

  it.each([['choices', setup], ['review', ready]])('%s: /compact, Enter, блок вставкой, Enter - и отвечено', async (kind, make) => {
    const t = make();
    expect(await t.answers.frame('s1')).toMatchObject({ kind, compactOk: true });
    expect((await press(t)).body.result).toBe('sent');
    expect(t.sent).toEqual([...COMPACT, [42, PROMPT, true], [42, '\r', false]]);
    expect((await t.answers.frame('s1')).kind).toBe('none');
    expect(t.logs.join('\n')).not.toContain('Прочитай');
  });

  it('свежий ответ, уже попавший в историю, - живой кадр с compactOk', async () => {
    const t = setup();
    t.world.items = { s1: [{ ...item, id: 'c1' }] };
    expect(await t.answers.frame('s1')).toMatchObject({ kind: 'choices', compactOk: true, history: { next: null } });
  });

  it.each([
    ['работает', 'none', (w) => { Object.assign(w.found.alpha, { state: 'active', choices: null }); }],
    ['пункт истории работающей', 'choices', (w) => {
      Object.assign(w.found.alpha, { state: 'active', choices: null });
      w.items = { s1: [item] };
    }, { entry: 'q0' }],
    ['открытый старый пункт готовой сессии', 'choices', (w) => {
      Object.assign(w.found.alpha, { choices: null, turnAt: 180 });
      w.items = { s1: [item, { id: 'm1', at: 160, kind: 'marked', text: 'Итог' }] };
    }, { entry: 'q0' }],
    ['отвеченный пункт (readOnly)', 'choices', (w) => {
      w.items = { s1: [item] };
      w.progress = { s1: { humanAt: 200 } };
    }, { entry: 'q0' }],
    ['диалог', 'dialog', (w) => {
      Object.assign(w.found.alpha, { choices: null, state: 'question', question: true, questionText: 'Какой фрукт выбрать для теста?' });
      w.screens[42] = DIALOG;
    }],
    ['unknown', 'none', (w) => {
      Object.assign(w.found.alpha, { vendor: 'zzz' });
    }],
  ])('%s: compactOk нет, compactFirst - 400, ничего не напечатано', async (_name, kind, change, at) => {
    const t = setup();
    change(t.world);
    const frame = await t.answers.frame('s1', at);
    expect(frame.kind).toBe(kind);
    expect(frame).not.toHaveProperty('compactOk');
    expect((await t.answers.press(body(frame.version, at))).status).toBe(400);
    expect(t.sent).toEqual([]);
  });

  it.each([
    ['вместе с выборами', { picks: [{ n: 1, letter: 'a' }] }],
    ['пустой notes', { notes: ' \n' }],
    ['не булев', { compactFirst: 'true' }],
    ['notes длиннее 8000', { notes: 'a'.repeat(8001) }],
  ])('%s - 400, ничего не напечатано', async (_name, over) => {
    const t = setup();
    expect((await press(t, over)).status).toBe(400);
    expect(t.sent).toEqual([]);
  });

  it.each([['choices', setup], ['review', ready]])('%s: начала ход после кадра - не sent, ничего не напечатано', async (_kind, make) => {
    const t = make();
    const { version } = await t.answers.frame('s1');
    Object.assign(t.world.found.alpha, { state: 'active', choices: null });
    expect((await t.answers.press(body(version))).body.result).not.toBe('sent');
    expect(t.sent).toEqual([]);
  });

  it('начала ход между вставкой /compact и Enter - Enter не нажат', async () => {
    const t = ready();
    t.world.onSend = () => { Object.assign(t.world.found.alpha, { state: 'active' }); };
    expect((await press(t)).body.result).toBe('unclear');
    expect(t.sent).toEqual([COMPACT[0]]);
  });

  it('/compact остался в поле после Enter - unclear, промпт не дописан', async () => {
    const t = setup();
    t.world.enterKept = true;
    expect((await press(t)).body.result).toBe('unclear');
    expect(t.sent).toEqual(COMPACT);
  });

  const otherSession = (t) => { t.world.found.alpha = { ...t.world.found.alpha, sessionId: 's9' }; };

  it.each([
    ['после /compact в окне другая сессия', '\r', 2],
    ['после вставки блока в окне другая сессия', PROMPT, 3],
  ])('%s - unclear, дальше не печатается', async (_name, when, count) => {
    const t = setup();
    t.world.onSend = (text) => { if (text === when) otherSession(t); };
    expect((await press(t)).body).toMatchObject({ result: 'unclear', reason: UNSENT });
    expect(t.sent).toEqual([...COMPACT, [42, PROMPT, true]].slice(0, count));
  });

  it('вставка блока не прошла - unclear, вопрос не отвечен', async () => {
    const t = setup();
    t.world.sendResult = (text) => (text === PROMPT ? { ok: false, reason: 'boom' } : { ok: true });
    const res = await press(t);
    expect(res.body).toMatchObject({ result: 'unclear', reason: UNSENT });
    expect(res.body.frame.kind).toBe('choices');
    expect(t.sent).toEqual([...COMPACT, [42, PROMPT, true]]);
  });

  const vendorSetup = (vendor, { review = false, deps = {} } = {}) => {
    const replyGuard = deps.replyGuard ?? createReplyGuard();
    const t = setup({ ...deps, replyGuard });
    const source = vendor === 'codex' ? 'codex-choices' : vendor;
    t.world.rows[0].vendor = vendor;
    Object.assign(t.world.found.alpha, {
      vendor, source, turnId: 'c1',
      ...(review ? { choices: null, turnAt: 180, summary: 'Готово.' } : {}),
    });
    if (review) t.world.rows[0].agentAsks = false;
    t.world.screen = (text) => (vendor === 'codex' ? codexScreen(text, LINE) : agyScreen(text, LINE));
    t.world.screens[42] = t.world.screen('');
    return { ...t, replyGuard };
  };

  it.each(['codex', 'agy'])('%s: живые choices и review имеют compactOk; item, closed, resumable и active — без compactOk', async (vendor) => {
    const choicesCtx = vendorSetup(vendor);
    expect(await choicesCtx.answers.frame('s1')).toMatchObject({ kind: 'choices', compactOk: true });

    const reviewCtx = vendorSetup(vendor, { review: true });
    expect(await reviewCtx.answers.frame('s1')).toMatchObject({ kind: 'review', compactOk: true });

    const itemCtx = vendorSetup(vendor, { review: true });
    itemCtx.world.items = { s1: [item, { id: 'm1', at: 160, kind: 'marked', text: 'Итог' }] };
    const itemFrame = await itemCtx.answers.frame('s1', { entry: 'q0' });
    expect(itemFrame).toMatchObject({ kind: 'choices', entry: 'q0' });
    expect(itemFrame).not.toHaveProperty('compactOk');
    expect((await itemCtx.answers.press(body(itemFrame.version, { entry: 'q0' }))).status).toBe(400);

    const activeCtx = vendorSetup(vendor);
    Object.assign(activeCtx.world.found.alpha, { state: 'active', choices: null });
    const activeFrame = await activeCtx.answers.frame('s1');
    expect(activeFrame.kind).toBe('none');
    expect(activeFrame).not.toHaveProperty('compactOk');
    expect((await activeCtx.answers.press(body(activeFrame.version))).status).toBe(400);

    const closedStub = { unread: () => [], find: (id) => (id === 's1' ? { id: 's1', name: 'alpha', at: 150, closedAt: 160 } : null), isUnread: () => true };
    const closedCtx = vendorSetup(vendor, { deps: { closed: closedStub } });
    closedCtx.world.rows[0].open = false;
    closedCtx.world.items = { s1: [item, { id: 'm1', at: 160, kind: 'marked', text: 'Итог' }] };
    const closedFrame = await closedCtx.answers.frame('s1', { entry: 'q0' });
    expect(closedFrame).toMatchObject({ kind: 'choices', closed: true });
    expect(closedFrame).not.toHaveProperty('compactOk');
    expect((await closedCtx.answers.press(body(closedFrame.version, { entry: 'q0' }))).status).toBe(400);

    const resumeStub = { status: () => null, target: (id) => (id === 's1' ? { vendor, title: 'alpha' } : null) };
    const resumableCtx = vendorSetup(vendor, { deps: { closed: closedStub, resume: resumeStub } });
    resumableCtx.world.rows[0].open = false;
    resumableCtx.world.items = { s1: [item, { id: 'm1', at: 160, kind: 'marked', text: 'Итог' }] };
    const resumableFrame = await resumableCtx.answers.frame('s1', { entry: 'm1' });
    expect(resumableFrame).toMatchObject({ kind: 'review', closed: true, resumable: true });
    expect(resumableFrame).not.toHaveProperty('compactOk');
    expect((await resumableCtx.answers.press(body(resumableFrame.version, { entry: 'm1' }))).status).toBe(400);
  });

  it.each(['codex', 'agy'])('%s: compactFirst отправляет /compact, Enter, промпт, Enter и помечает ход отвеченным', async (vendor) => {
    const t = vendorSetup(vendor);
    expect((await press(t)).body.result).toBe('sent');
    expect(t.sent).toEqual([...COMPACT, [42, PROMPT, true], [42, '\r', false]]);
    expect((await t.answers.frame('s1')).kind).toBe('none');
    expect(t.replyGuard.state('s1', 'c1')).toBe('sent');
  });

  it('agy: слэш-попап после вставки /compact проходит textLanded и завершает обе половины', async () => {
    const t = vendorSetup('agy');
    t.world.screen = (text) => (text === '/compact' ? `${LINE}\n${AGY_SLASH_COMPACT}` : agyScreen(text, LINE));
    t.world.screens[42] = agyScreen('', LINE);
    expect((await press(t)).body.result).toBe('sent');
    expect(t.sent).toEqual([...COMPACT, [42, PROMPT, true], [42, '\r', false]]);
    expect((await t.answers.frame('s1')).kind).toBe('none');
    expect(t.replyGuard.state('s1', 'c1')).toBe('sent');
  });

  it.each(['codex', 'agy'])('%s: смена панели до вставки follow-up промпта — unclear без вставки и без второго Enter', async (vendor) => {
    const t = vendorSetup(vendor);
    let compactEnterSent = false;
    t.world.onSend = (text) => { if (text === '\r') compactEnterSent = true; };
    t.world.onGetText = () => {
      if (compactEnterSent) t.world.panes = { 42: [{ pane_id: 99, title: '✳ alpha' }] };
    };
    const res = await press(t);
    expect(res.body).toMatchObject({ result: 'unclear', reason: UNSENT });
    expect(t.sent).toEqual(COMPACT);
    expect(t.replyGuard.state('s1', 'c1')).toBe('unclear');
    expect(await t.answers.frame('s1')).toMatchObject({ kind: 'none', reason: 'отправка не подтверждена: проверьте поле сессии' });
  });

  it.each(['codex', 'agy'])('%s: смена панели до второго Enter — unclear без второго Enter', async (vendor) => {
    const t = vendorSetup(vendor);
    t.world.onSend = (text) => {
      if (text === PROMPT) t.world.panes = { 42: [{ pane_id: 99, title: '✳ alpha' }] };
    };
    const res = await press(t);
    expect(res.body).toMatchObject({ result: 'unclear', reason: UNSENT });
    expect(t.sent).toEqual([...COMPACT, [42, PROMPT, true]]);
    expect(t.replyGuard.state('s1', 'c1')).toBe('unclear');
    expect(await t.answers.frame('s1')).toMatchObject({ kind: 'none', reason: 'отправка не подтверждена: проверьте поле сессии' });
  });
});

describe('createSessionAnswers: диалог из <id>.dialog.json', () => {
  const FRUIT = 'Какой фрукт выбрать для теста?';
  const fruitTab = (over = {}) => ({
    header: 'Фрукт', question: FRUIT, multiSelect: false,
    options: [{ label: 'Яблоко', description: 'Красное' }, { label: 'Груша', description: 'Сладкая' }, { label: 'Слива', description: 'Тёмная' }],
    ...over,
  });
  const colorTab = {
    header: 'Цвет', question: 'Какой цвет кнопки?', multiSelect: false,
    options: [{ label: 'Красный' }, { label: 'Синий' }, { label: 'Белый' }],
  };
  const asking = (world) => {
    world.found.alpha = { sessionId: 's1', title: 'alpha', state: 'active', choices: null, question: true, questionText: FRUIT };
  };
  const FRUIT_OPTIONS = [{ n: 1, text: 'Яблоко' }, { n: 2, text: 'Груша' }, { n: 3, text: 'Слива' }];

  it('файл с message: вопрос и подписи из файла, message в кадре', async () => {
    const { answers, world } = setup();
    asking(world);
    world.screens[42] = DIALOG;
    // Экран показывает конец длинного вопроса: в кадре — полный из файла.
    const full = `Начало длинного вопроса. ${FRUIT}`;
    world.dialogs = { s1: { question: FRUIT, message: 'Текст хода', questions: [fruitTab({ question: full })] } };
    expect(await answers.frame('s1')).toMatchObject({
      kind: 'dialog', message: 'Текст хода', dialog: { question: full, options: FRUIT_OPTIONS },
    });
  });

  it('файл от другого вопроса или с кривыми вкладками — как без файла, без message', async () => {
    const { answers, world } = setup();
    asking(world);
    world.screens[42] = DIALOG;
    world.dialogs = { s1: { question: 'Другой вопрос?', message: 'Чужой текст', questions: [fruitTab()] } };
    const foreign = await answers.frame('s1');
    expect(foreign).toMatchObject({ kind: 'dialog', dialog: { question: FRUIT, options: FRUIT_OPTIONS } });
    expect('message' in foreign).toBe(false);
    world.dialogs = { s1: { question: FRUIT, questions: [null, 5, { question: FRUIT, options: 'x' }, { question: FRUIT, options: [{ label: 7 }] }] } };
    expect(await answers.frame('s1')).toMatchObject({ kind: 'dialog', dialog: { question: FRUIT, options: FRUIT_OPTIONS } });
  });

  it('message дописан позже: новая версия, нажатие по старой — 409, ничего не напечатано', async () => {
    const { answers, world, sent } = setup();
    asking(world);
    world.screens[42] = DIALOG;
    world.dialogs = { s1: { question: FRUIT, questions: [fruitTab()] } };
    const before = await answers.frame('s1');
    expect('message' in before).toBe(false);
    world.dialogs.s1 = { ...world.dialogs.s1, message: 'Текст хода' };
    const after = await answers.frame('s1');
    expect(after.message).toBe('Текст хода');
    expect(after.version).not.toBe(before.version);
    expect((await answers.press({ id: 's1', version: before.version, picks: [{ option: 1 }] })).status).toBe(409);
    expect(sent).toEqual([]);
  });

  it('две вкладки: кадр той, чьи подписи на экране', async () => {
    const { answers, world } = setup();
    asking(world);
    world.screens[42] = DIALOG.replace(FRUIT, 'Какой цвет кнопки?').replace('Яблоко', 'Красный').replace('Груша', 'Синий').replace('Слива', 'Белый');
    world.dialogs = { s1: { question: FRUIT, questions: [fruitTab(), colorTab] } };
    expect(await answers.frame('s1')).toMatchObject({
      kind: 'dialog', dialog: { question: 'Какой цвет кнопки?', options: [{ n: 1, text: 'Красный' }, { n: 2, text: 'Синий' }, { n: 3, text: 'Белый' }] },
    });
  });

  it('ревью codex: перенесённая подпись целого диалога — кадр из файла с полной подписью', async () => {
    const { answers, world } = setup();
    asking(world);
    world.screens[42] = DIALOG;
    world.dialogs = { s1: { question: FRUIT, questions: [fruitTab({ options: [{ label: 'Яблоко красное и хрустящее' }, { label: 'Груша' }, { label: 'Слива' }] })] } };
    expect(await answers.frame('s1')).toMatchObject({
      kind: 'dialog', dialog: { options: [{ n: 1, text: 'Яблоко красное и хрустящее' }, { n: 2, text: 'Груша' }, { n: 3, text: 'Слива' }] },
    });
  });

  it('вкладка с multiSelect — none', async () => {
    const { answers, world } = setup();
    asking(world);
    world.screens[42] = DIALOG;
    world.dialogs = { s1: { question: FRUIT, questions: [fruitTab({ multiSelect: true })] } };
    expect(await answers.frame('s1')).toMatchObject({ kind: 'none', reason: 'диалог с несколькими ответами не поддерживается' });
  });

  describe('прокрученный список в низком окне (ADR 0003, снимки nb 2.1.340)', () => {
    const COLOR = 'Какой цвет выбрать для теста?';
    const fixture = (name) => fs.readFileSync(new URL(`../fixtures/${name}`, import.meta.url), 'utf8');
    const LOW = fixture('dialog-single-v340-scrolled.txt');
    const TALL = fixture('dialog-single-v340.txt');
    const colorFile = (over = {}) => ({
      header: 'Цвет', question: COLOR, multiSelect: false,
      options: ['Красный', 'Зелёный', 'Синий', 'Жёлтый'].map((label) => ({ label, description: '…' })),
      ...over,
    });
    const COLOR_OPTIONS = ['Красный', 'Зелёный', 'Синий', 'Жёлтый'].map((text, i) => ({ n: i + 1, text }));
    const asks = (world, screen, questions = [colorFile()]) => {
      world.found.alpha = { sessionId: 's1', title: 'alpha', state: 'active', choices: null, question: true, questionText: COLOR };
      world.screens[42] = screen;
      world.dialogs = { s1: { question: COLOR, message: 'Текст хода', questions } };
    };

    it.each([['more-one'], ['more-two'], ['more-two-unmarked'], ['more-lines']])(
      '2.1.358, %s: кадр из файла; пункт, которого нет на экране, печатается своим номером',
      async (name) => {
        const { answers, world, sent } = setup();
        asks(world, fixture(`dialog-single-v358-${name}.txt`));
        const frame = await answers.frame('s1');
        expect(frame).toMatchObject({ kind: 'dialog', dialog: { question: COLOR, options: COLOR_OPTIONS } });
        expect((await answers.press({ id: 's1', version: frame.version, picks: [{ option: 5 }] })).status).toBe(400);
        expect(sent).toEqual([]);
        world.onSend = () => { world.screens[42] = choicesScreen(''); };
        const res = await answers.press({ id: 's1', version: frame.version, picks: [{ option: 4 }] });
        expect(res.body.result).toBe('sent');
        expect(sent).toEqual([[42, '4', false]]);
      },
    );

    it('2.1.358, обрезанный список без файла — none, а не меню из видимых пунктов', async () => {
      const { answers, world } = setup();
      asks(world, fixture('dialog-single-v358-more-two-unmarked.txt'));
      world.dialogs = {};
      expect(await answers.frame('s1')).toMatchObject({ kind: 'none', reason: 'на экране не видно этого ответа' });
    });

    it('без файла — none, как раньше', async () => {
      const { answers, world } = setup();
      asks(world, LOW);
      world.dialogs = {};
      expect(await answers.frame('s1')).toMatchObject({ kind: 'none', reason: 'на экране не видно этого ответа' });
    });

    it('с файлом — кадр из файла; цифра скрытого за ↓ пункта, экран сменился — sent', async () => {
      const { answers, world, sent } = setup();
      asks(world, LOW);
      const frame = await answers.frame('s1');
      expect(frame).toMatchObject({ kind: 'dialog', message: 'Текст хода', dialog: { question: COLOR, options: COLOR_OPTIONS } });
      expect(frame.waiting.map((w) => w.id)).toContain('s1');
      world.onSend = () => { world.screens[42] = choicesScreen(''); };
      const res = await answers.press({ id: 's1', version: frame.version, picks: [{ option: 4 }] });
      expect(res.body.result).toBe('sent');
      expect(sent).toEqual([[42, '4', false]]);
      // «Type something else» (k+1) в кадре нет — его номер не печатается.
      expect((await answers.press({ id: 's1', version: frame.version, picks: [{ option: 5 }] })).status).toBe(409);
    });

    it('высокое окно: «Type something else» в кадр не идёт, кадр из файла', async () => {
      const { answers, world } = setup();
      asks(world, TALL);
      const frame = await answers.frame('s1');
      expect(frame).toMatchObject({ kind: 'dialog', dialog: { question: COLOR, options: COLOR_OPTIONS } });
      expect((await answers.press({ id: 's1', version: frame.version, picks: [{ option: 5 }] })).status).toBe(400);
    });

    it('курсор на «Type something else» — none', async () => {
      const { answers, world } = setup();
      asks(world, TALL.replace('❯', ' ').replace('    \x1b[38;5;246m5. Type something else', '  ❯ 5. Type something else'));
      expect(await answers.frame('s1')).toMatchObject({ kind: 'none', reason: 'курсор в поле ввода диалога' });
    });

    it('multiSelect в низком окне (снимок 06.12) — none', async () => {
      const { answers, world } = setup();
      asks(world, MULTI_SCROLLED);
      world.found.alpha.questionText = 'Какие цвета выбрать для теста?';
      world.dialogs = { s1: { question: 'Какие цвета выбрать для теста?', questions: [colorFile({ question: 'Какие цвета выбрать для теста?', multiSelect: true })] } };
      expect(await answers.frame('s1')).toMatchObject({ kind: 'none' });
    });

    it('после цифры экран не изменился — unclear', async () => {
      const { answers, world, sent } = setup();
      asks(world, LOW);
      const { version } = await answers.frame('s1');
      const res = await answers.press({ id: 's1', version, picks: [{ option: 2 }] });
      expect(res.body).toMatchObject({ result: 'unclear' });
      expect(sent).toEqual([[42, '2', false]]);
    });

    it('видимый кусок сменился между кадром и нажатием — refused, ничего не напечатано', async () => {
      const { answers, world, sent } = setup();
      asks(world, LOW);
      const { version } = await answers.frame('s1');
      world.screens[42] = LOW.replace('Синий', 'Голубой');
      const res = await answers.press({ id: 's1', version, picks: [{ option: 2 }] });
      expect(res.body).toMatchObject({ result: 'refused' });
      expect(sent).toEqual([]);
    });

    it('диалог разрешения «1. Yes / 2. No» при вариантах Yes/No — none', async () => {
      const { answers, world } = setup();
      const perm = [RULE, '  Bash command', '', '  rm -rf build', '', '  Do you want to proceed?', '  ❯ 1. Yes',
        '  ↓ 2. No', '', '  Esc to cancel · Enter to select · Esc to cancel', ''].join('\n');
      asks(world, perm, [colorFile({ header: 'Bash', question: 'Do you want to proceed?', options: [{ label: 'Yes' }, { label: 'No' }] })]);
      expect(await answers.frame('s1')).toMatchObject({ kind: 'none', reason: 'на экране не видно этого ответа' });
    });

    it('header или вопрос на экране не те, что в файле — none', async () => {
      const { answers, world } = setup();
      asks(world, LOW, [colorFile({ header: 'Оттенок' })]);
      expect((await answers.frame('s1')).kind).toBe('none');
      asks(world, LOW, [colorFile({ question: 'Какой цвет выбрать для теста? Подробно' })]);
      expect((await answers.frame('s1')).kind).toBe('none');
    });

    it('видна строка варианта без вопроса и Ask — none', async () => {
      const { answers, world } = setup();
      asks(world, ['    2. Зелёный', '       Спокойный', '  ❯ 3. Синий', '  ↓ 4. Жёлтый', '', '  Enter to select · Esc to cancel', ''].join('\n'));
      expect(await answers.frame('s1')).toMatchObject({ kind: 'none', reason: 'на экране не видно этого ответа' });
    });

    it('две одинаковые вкладки — none', async () => {
      const { answers, world } = setup();
      asks(world, LOW, [colorFile(), colorFile()]);
      expect(await answers.frame('s1')).toMatchObject({ kind: 'none', reason: 'неясно, какая вкладка диалога на экране' });
    });

    it('подпись на экране не та, что в файле — none', async () => {
      const { answers, world } = setup();
      asks(world, LOW.replace('Зелёный', 'Изумрудный'));
      expect(await answers.frame('s1')).toMatchObject({ kind: 'none', reason: 'на экране не видно этого ответа' });
    });

    it('вопрос перенесён в узком окне — переносы не считаются', async () => {
      const { answers, world } = setup();
      asks(world, LOW.replace('Какой цвет выбрать для теста?', 'Какой цвет выбрать\r\n  для теста?'));
      expect(await answers.frame('s1')).toMatchObject({ kind: 'dialog', dialog: { question: COLOR } });
    });

    it('ревью codex: последняя строка «↓ N.» без описания — не целый диалог с обрезанным меню', async () => {
      const { answers, world } = setup();
      const noDesc = LOW.split('\n').filter((l) => !l.includes('Холодный')).join('\n');
      asks(world, noDesc);
      world.dialogs = {};
      expect(await answers.frame('s1')).toMatchObject({ kind: 'none', reason: 'на экране не видно этого ответа' });
      asks(world, noDesc);
      expect(await answers.frame('s1')).toMatchObject({ kind: 'dialog', dialog: { options: COLOR_OPTIONS } });
    });

    it('ревью codex: новый вызов с тем же вопросом (другой toolUseId) — новая версия, нажатие по старой — 409', async () => {
      const { answers, world, sent } = setup();
      asks(world, LOW);
      world.dialogs.s1.toolUseId = 'toolu_1';
      const first = await answers.frame('s1');
      expect('toolUseId' in first).toBe(false);
      world.dialogs.s1 = { ...world.dialogs.s1, toolUseId: 'toolu_2' };
      expect((await answers.press({ id: 's1', version: first.version, picks: [{ option: 1 }] })).status).toBe(409);
      const second = await answers.frame('s1');
      expect(second.version).not.toBe(first.version);
      expect(sent).toEqual([]);
    });

    it('ревью codex: длинный вопрос (больше 400 знаков) сверяется целиком', async () => {
      const { answers, world } = setup();
      const long = `${'Очень длинный вопрос про цвет кнопки, '.repeat(14)}какой выбрать?`;
      asks(world, LOW.replace(COLOR, long), [colorFile({ question: long })]);
      world.found.alpha.questionText = long;
      world.dialogs.s1.question = long;
      expect(await answers.frame('s1')).toMatchObject({ kind: 'dialog', dialog: { question: long } });
    });

    it('ревью codex 2: подписи вкладки, а над ними чужой вопрос (разрешение) — кадр с экрана, не из файла', async () => {
      const { answers, world } = setup();
      const perm = TALL.replace(COLOR, 'Do you want to proceed?').replace('Ask', 'Bash');
      asks(world, perm);
      const frame = await answers.frame('s1');
      expect(frame).toMatchObject({ kind: 'dialog', dialog: { question: 'Do you want to proceed?' } });
    });

    it('ревью codex 2: черновик в поле своего текста 2.1.340 — не пункт; курсор на нём — none', async () => {
      const { answers, world } = setup();
      const draft = TALL.replace('Type something else', 'мой черновик');
      asks(world, draft);
      expect(await answers.frame('s1')).toMatchObject({ kind: 'dialog', dialog: { options: COLOR_OPTIONS } });
      world.dialogs = {};
      expect(await answers.frame('s1')).toMatchObject({ kind: 'dialog', dialog: { options: COLOR_OPTIONS } });
      asks(world, draft.replace('❯', ' ').replace('    \x1b[38;5;246m5. мой черновик', '  ❯ 5. мой черновик'));
      expect(await answers.frame('s1')).toMatchObject({ kind: 'none', reason: 'курсор в поле ввода диалога' });
    });

    it('ревью codex 2: экран перестал читаться при том же вызове — refused с причиной, не 409', async () => {
      const { answers, world, wezterm, sent } = setup();
      asks(world, LOW);
      world.dialogs.s1.toolUseId = 'toolu_1';
      const { version } = await answers.frame('s1');
      wezterm.getText.mockImplementation(async () => ({ ok: false, reason: 'нет сокета' }));
      const res = await answers.press({ id: 's1', version, picks: [{ option: 1 }] });
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ result: 'refused', reason: 'экран не прочитан' });
      expect(sent).toEqual([]);
    });

    it('ревью codex 2: новый вызов с тем же экраном сразу после ответа — не «ответ отправлен»', async () => {
      const { answers, world } = setup();
      asks(world, LOW);
      world.dialogs.s1.toolUseId = 'toolu_1';
      world.onSend = () => { world.screens[42] = choicesScreen(''); };
      const { version } = await answers.frame('s1');
      expect((await answers.press({ id: 's1', version, picks: [{ option: 1 }] })).body.result).toBe('sent');
      world.screens[42] = LOW;
      world.dialogs.s1 = { ...world.dialogs.s1, toolUseId: 'toolu_2' };
      expect(await answers.frame('s1')).toMatchObject({ kind: 'dialog' });
      world.dialogs.s1 = { ...world.dialogs.s1, toolUseId: 'toolu_1' };
      expect(await answers.frame('s1')).toMatchObject({ kind: 'none', reason: 'ответ отправлен' });
    });

    describe('докрученный до низа список (решение head 09.12: k+1 своего текста пропускается)', () => {
      const bottom = (free = 'Type something else', extra = []) => [
        RULE, '  Ask · Цвет', '', `  ${COLOR}`, '  ↑ 3. Синий', '       Холодный, глубокий', '  ❯ 4. Жёлтый', '       Светлый, заметный',
        `    5. ${free}`, ...extra, '', '  ↑/↓ to navigate · Enter to select · Esc to cancel', `${RULE} .ask-probe ─`, '',
      ].join('\n');

      it('видимый «k+1. Type something else» — кадр без него, цифра 1..k печатается', async () => {
        const { answers, world, sent } = setup();
        asks(world, bottom());
        const frame = await answers.frame('s1');
        expect(frame).toMatchObject({ kind: 'dialog', dialog: { question: COLOR, options: COLOR_OPTIONS } });
        expect((await answers.press({ id: 's1', version: frame.version, picks: [{ option: 5 }] })).status).toBe(400);
        world.onSend = () => { world.screens[42] = choicesScreen(''); };
        const res = await answers.press({ id: 's1', version: frame.version, picks: [{ option: 1 }] });
        expect(res.body.result).toBe('sent');
        expect(sent).toEqual([[42, '1', false]]);
      });

      it('k+1 с другой подписью (черновик) — none; k+2 — none', async () => {
        const { answers, world } = setup();
        asks(world, bottom('мой черновик'));
        expect(await answers.frame('s1')).toMatchObject({ kind: 'none', reason: 'на экране не видно этого ответа' });
        asks(world, bottom('Type something else', ['    6. Ещё пункт']));
        expect(await answers.frame('s1')).toMatchObject({ kind: 'none', reason: 'на экране не видно этого ответа' });
      });
    });
  });
});

// Кадр review (ADR 0004): готовая сессия без вопросов, текст из answer.json.
describe('createSessionAnswers: waiting (значок трея)', () => {
  it('самая давняя первой, без просмотренных; список из кеша службы, ни кадра, ни экрана', () => {
    const { answers, world, winMan, wezterm } = setup();
    world.rows.push(row('s3', 'gamma', 30, { agentSeen: true, lastActivity: 50 }));
    world.windows[30] = { path: WEZ, processId: 44, title: 'gamma' };
    expect(answers.waiting()).toEqual([{ id: 's2', name: 'beta' }, { id: 's1', name: 'alpha' }]);
    expect(winMan.claudeWtSessions.mock.calls).toEqual([[{ openOnly: true }]]);
    expect(winMan.claudeWtWindowChoices).not.toHaveBeenCalled();
    expect(wezterm.list).not.toHaveBeenCalled();
    expect(wezterm.getText).not.toHaveBeenCalled();
  });

  it('без окна не WezTerm и только что отвеченной', async () => {
    const { answers, world } = setup();
    const { version } = await answers.frame('s1');
    await answers.press({ id: 's1', version, picks: [{ n: 1, letter: 'a' }] });
    expect(answers.waiting()).toEqual([{ id: 's2', name: 'beta' }]);
    world.windows[20].path = 'C:\\Windows\\explorer.exe';
    expect(answers.waiting()).toEqual([]);
  });

  it('список не прочитан — исключение, а не пустой список', () => {
    const { answers, winMan } = setup();
    winMan.claudeWtSessions.mockReturnValueOnce({ ok: false, reason: 'нет statePath' });
    expect(() => answers.waiting()).toThrow('нет statePath');
  });

  it('показ кадра читает список через кеш службы, нажатие и кадр его ответа — мимо', async () => {
    const { answers, winMan } = setup();
    const { version } = await answers.frame('s1');
    expect(winMan.claudeWtSessions.mock.calls).toEqual([[{ openOnly: true }]]);
    winMan.claudeWtSessions.mockClear();
    await answers.press({ id: 's1', version, picks: [{ n: 1, letter: 'a' }] });
    const calls = winMan.claudeWtSessions.mock.calls;
    expect(calls.length).toBeGreaterThan(1);
    for (const [opts] of calls) expect(opts).toEqual({ openOnly: true, oneOff: true });
  });
});

describe('createSessionAnswers: review', () => {
  const ids = (frame) => frame.waiting.map((w) => w.id);
  const FULL = 'Внёс обе правки.\n\n| файл | что |\n|---|---|\n| a.md | правка |';

  function reviewSetup(deps = {}) {
    const files = { s3: { text: FULL, at: 510 } };
    const readAnswer = vi.fn((dir, id, turnAt) => (files[id] && files[id].at >= turnAt ? files[id].text : null));
    const ctx = setup({ readAnswer, ...deps });
    const { world } = ctx;
    world.rows.push(row('s3', 'gamma', 30, { agentAsks: false, lastActivity: 50 }));
    world.windows[30] = { path: WEZ, processId: 44, title: 'gamma' };
    world.found.gamma = { sessionId: 's3', title: 'gamma', state: 'review', choices: null, questionText: '', turnAt: 500, summary: 'Внёс обе правки.' };
    world.screens[44] = choicesScreen('', 'Внёс обе правки.');
    world.paneTitles[44] = '✳ gamma';
    return { ...ctx, files, readAnswer };
  }

  it('Codex review rejects another turn file and versions turns independently of timestamps', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-review-'));
    try {
      const { answers, world } = reviewSetup({ readAnswer: (_dir, id, at, progress) => readAnswerFile(dir, id, at, progress) });
      Object.assign(world.found.gamma, { vendor: 'codex', source: 'codex-choices', turnId: 'one', turnAt: 500.25 });
      const file = path.join(dir, 's3.answer.json');
      fs.writeFileSync(file, JSON.stringify({ text: FULL, at: 500.5, turnId: 'two' }));
      const first = await answers.frame('s3');
      expect(first).toMatchObject({ kind: 'review', text: 'Внёс обе правки.', textFrom: 'summary' });
      world.found.gamma.turnId = 'three';
      const next = await answers.frame('s3');
      expect(next.version).not.toBe(first.version);
      fs.writeFileSync(file, JSON.stringify({ text: FULL, at: 500.25, turnId: 'three' }));
      expect(await answers.frame('s3')).toMatchObject({ kind: 'review', text: FULL, textFrom: 'answer' });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('готовая без вопросов — кадр review с текстом файла, экран не читается', async () => {
    const { answers, wezterm } = reviewSetup();
    expect(await answers.frame('s3')).toEqual({
      version: expect.any(String), id: 's3', name: 'gamma', state: 'review', at: 50, kind: 'review',
      text: FULL, textFrom: 'answer', notesOk: true, compactOk: true, history: null,
      waiting: [{ id: 's3', name: 'gamma' }, { id: 's2', name: 'beta' }, { id: 's1', name: 'alpha' }],
    });
    expect(wezterm.list).not.toHaveBeenCalledWith(44);
    expect(wezterm.getText).not.toHaveBeenCalledWith(44, expect.anything());
  });

  it('у готовой ответ с `@путь` в конце уходит с пробелом', async () => {
    const { answers, sent } = reviewSetup();
    const { version } = await answers.frame('s3');
    expect((await answers.press({ id: 's3', version, picks: [], notes: '@/tmp/a.png' })).body.result).toBe('sent');
    expect(sent).toEqual([[44, '@/tmp/a.png ', true], [44, '\r', false]]);
  });

  it('кадр без id — самая давняя, готовая тоже', async () => {
    const { answers } = reviewSetup();
    expect(await answers.frame()).toMatchObject({ id: 's3', kind: 'review' });
  });

  it('answer.json читается только у цели кадра', async () => {
    const { answers, world, readAnswer } = reviewSetup();
    world.rows.push(row('s4', 'delta', 40, { agentAsks: false, lastActivity: 60 }));
    world.windows[40] = { path: WEZ, processId: 45, title: 'delta' };
    world.found.delta = { sessionId: 's4', title: 'delta', state: 'review', choices: null, turnAt: 1, summary: 'x' };
    const frame = await answers.frame('s1');
    expect(ids(frame)).toEqual(['s3', 's4', 's2', 's1']);
    expect(readAnswer).not.toHaveBeenCalled();
    await answers.frame('s4');
    expect(readAnswer).toHaveBeenCalledTimes(1);
    expect(readAnswer).toHaveBeenCalledWith('p', 's4', 1, expect.objectContaining({ turnAt: 1 }));
  });

  it('нет файла или файл прошлого хода — summary', async () => {
    const { answers, files } = reviewSetup();
    files.s3.at = 499;
    expect(await answers.frame('s3')).toMatchObject({ kind: 'review', text: 'Внёс обе правки.', textFrom: 'summary' });
    delete files.s3;
    expect(await answers.frame('s3')).toMatchObject({ kind: 'review', text: 'Внёс обе правки.', textFrom: 'summary' });
  });

  it('просмотренная готовая не в waiting и с includeSeen, по id — review', async () => {
    const { answers, world } = reviewSetup();
    world.rows[2].agentSeen = true;
    expect(ids(await answers.frame('s1'))).toEqual(['s2', 's1']);
    expect(ids(await answers.frame('s1', { includeSeen: true }))).toEqual(['s2', 's1']);
    expect(await answers.frame('s3')).toMatchObject({ kind: 'review', text: FULL });
  });

  it('просмотрена и кадр пересобран до нажатия — версия та же, нажатие проходит', async () => {
    const { answers, world } = reviewSetup();
    const { version } = await answers.frame('s3');
    world.rows[2].agentSeen = true;
    expect((await answers.frame('s3')).version).toBe(version);
    expect((await answers.press({ id: 's3', version, picks: [], notes: 'ок' })).body.result).toBe('sent');
  });

  const HIDDEN = [
    ['тихий ход', {}, (w) => { w.rows[2].agentQuiet = true; }],
    ['ребёнок head', { childIds: () => new Set(['s3']) }, () => {}],
    ['погашенная', { dimmedIds: () => new Set(['s3']) }, () => {}],
  ];

  it.each(HIDDEN)('по прямой просьбе (id) готовая открывается: %s', async (_name, deps, arrange) => {
    const { answers, world } = reviewSetup(deps);
    arrange(world);
    expect(await answers.frame('s3')).toMatchObject({ kind: 'review', text: FULL });
    Object.assign(world.rows[2], { agentState: 'idle', agentEvent: 'compact' });
    world.found.gamma.state = 'idle';
    expect(await answers.frame('s3')).toMatchObject({ kind: 'none', reason: 'нет вопросов' });
  });

  it.each(HIDDEN)('по hwnd окна готовая идёт первой с active: %s', async (_name, deps, arrange) => {
    const { answers, world } = reviewSetup(deps);
    arrange(world);
    const got = await answers.frame(undefined, { hwnd: 30 });
    expect(got).toMatchObject({ id: 's3', kind: 'review', text: FULL, active: true });
    expect(ids(got)).toEqual(['s2', 's1']);
  });

  it('по hwnd окна работающая идёт первой с active, ждущие — в waiting', async () => {
    const { answers, world } = reviewSetup();
    Object.assign(world.rows[2], { agentState: 'active', agentQuiet: true });
    world.found.gamma.state = 'active';
    const got = await answers.frame(undefined, { hwnd: 30 });
    expect(got).toMatchObject({ kind: 'none', reason: 'агент работает', notesOk: true, active: true });
    expect(got.id).not.toBe('s2');
    expect(got.waiting.map((w) => w.id)).toContain('s2');
  });

  it('второе окно с тем же заголовком (индекс свёл к одной сессии) — refused, ничего не напечатано', async () => {
    const { answers, world, sent } = reviewSetup();
    world.windows[99] = { path: WEZ, processId: 49, title: '✳ gamma' };
    const { version } = await answers.frame('s3');
    const res = await answers.press({ id: 's3', version, picks: [], notes: 'ок' });
    expect(res.body).toMatchObject({ result: 'refused', reason: 'у сессии есть тёзка, окно не однозначно' });
    expect(sent).toEqual([]);
  });

  it.each([
    ['перечисление упало', (winMan) => { winMan.getVisibleWindowIds = () => { throw new Error('addon'); }; }],
    ['своего окна нет в списке', (winMan) => { winMan.getVisibleWindowIds = () => [10, 20]; }],
  ])('окна не сверить — refused, ничего не напечатано: %s', async (_name, arrange) => {
    const { answers, winMan, sent } = reviewSetup();
    const { version } = await answers.frame('s3');
    arrange(winMan);
    const res = await answers.press({ id: 's3', version, picks: [], notes: 'ок' });
    expect(res.body).toMatchObject({ result: 'refused', reason: 'окна не сверены, окно не однозначно' });
    expect(sent).toEqual([]);
  });

  it('isTerminalWindow службы: окно без данных пропускается, сбой — refused', async () => {
    const { answers, world, winMan, sent } = reviewSetup();
    winMan.isTerminalWindow = vi.fn((w) => w.path === WEZ);
    winMan.getVisibleWindowIds = () => [10, 20, 30, 77]; // 77 — окна уже нет
    const { version } = await answers.frame('s3');
    expect((await answers.press({ id: 's3', version, picks: [], notes: 'ок' })).body.result).toBe('sent');
    world.time += REPLY_HOLD_MS + 1;
    world.found.gamma = { ...world.found.gamma, turnAt: 700 };
    const next = await answers.frame('s3');
    winMan.isTerminalWindow = () => { throw new Error('addon'); };
    const res = await answers.press({ id: 's3', version: next.version, picks: [], notes: 'ок' });
    expect(res.body).toMatchObject({ result: 'refused', reason: 'окна не сверены, окно не однозначно' });
    expect(sent).toHaveLength(2);
  });

  it('пока ложилась вставка, ход без промпта человека кончился новым ответом (без answer.json) — Enter не нажат', async () => {
    const { answers, world, files, sent } = reviewSetup();
    delete files.s3;
    const { version } = await answers.frame('s3');
    world.onSend = (text) => { if (text !== '\r') world.fresh.gamma = { ...world.found.gamma, summary: 'Новый ответ' }; };
    const res = await answers.press({ id: 's3', version, picks: [], notes: 'ок' });
    expect(res.body).toMatchObject({ result: 'unclear', reason: 'ответ в поле ввода, Enter не нажат' });
    expect(sent).toEqual([[44, 'ок', true]]);
  });

  it('пока ложилась вставка, answer.json сменился — Enter не нажат', async () => {
    const { answers, world, files, sent } = reviewSetup();
    const { version } = await answers.frame('s3');
    world.onSend = (text) => { if (text !== '\r') files.s3 = { text: `${FULL}\n\nДописано`, at: 520 }; };
    const res = await answers.press({ id: 's3', version, picks: [], notes: 'ок' });
    expect(res.body).toMatchObject({ result: 'unclear', reason: 'ответ в поле ввода, Enter не нажат' });
    expect(sent).toEqual([[44, 'ок', true]]);
  });

  it('окно сессии сменилось между кадром и нажатием (тот же заголовок) — refused', async () => {
    const { answers, world, sent } = reviewSetup();
    const { version } = await answers.frame('s3');
    world.windows[31] = { ...world.windows[30] };
    delete world.windows[30];
    world.rows[2].windowId = 31;
    const res = await answers.press({ id: 's3', version, picks: [], notes: 'ок' });
    expect(res.body).toMatchObject({ result: 'refused', reason: 'окно сессии сменилось' });
    expect(sent).toEqual([]);
  });

  it('ход без промпта человека (turnAt тот же) кончился новым ответом — 409, ничего не напечатано', async () => {
    const { answers, files, sent } = reviewSetup();
    const { version } = await answers.frame('s3');
    files.s3 = { text: 'Новый ответ после отчёта субагента', at: 520 };
    const res = await answers.press({ id: 's3', version, picks: [], notes: 'ок' });
    expect(res.status).toBe(409);
    expect(res.body.frame).toMatchObject({ kind: 'review', text: 'Новый ответ после отчёта субагента' });
    expect(sent).toEqual([]);
  });

  it('просмотренная с вариантами при includeSeen — в waiting, готовая просмотренная — нет', async () => {
    const { answers, world } = reviewSetup();
    world.rows[0].agentSeen = true;
    world.rows[2].agentSeen = true;
    expect(ids(await answers.frame('s1', { includeSeen: true }))).toEqual(['s2', 's1']);
  });

  it.each([
    ['тихий ход', {}, (w) => { w.rows[2].agentQuiet = true; }],
    ['ребёнок head', { childIds: () => new Set(['s3']) }, () => {}],
    ['погашенная', { dimmedIds: () => new Set(['s3']) }, () => {}],
  ])('готовая не в waiting ни с флагом, ни без: %s', async (_name, deps, arrange) => {
    const { answers, world } = reviewSetup(deps);
    arrange(world);
    for (const includeSeen of [false, true]) {
      expect(ids(await answers.frame('s1', { includeSeen }))).not.toContain('s3');
    }
  });

  it('у готовой тёзка с тем же заголовком — none, не в waiting', async () => {
    const { answers, world } = reviewSetup();
    world.rows.push(row('s9', 'gamma', 90, { agentAsks: false, agentSeen: true }));
    expect(await answers.frame('s3')).toMatchObject({ kind: 'none', reason: 'у сессии есть тёзка, окно не однозначно' });
    expect(ids(await answers.frame('s1'))).not.toContain('s3');
  });

  it('review → idle по attention: turnAt тот же — версия та же, нажатие проходит', async () => {
    const { answers, world, sent } = reviewSetup();
    const { version } = await answers.frame('s3');
    Object.assign(world.rows[2], { agentState: 'idle', agentEvent: 'attention', lastActivity: 110 });
    // attention пересчитывает сводку: текст файла тот же — нажатие не stale.
    world.found.gamma = { ...world.found.gamma, state: 'idle', summary: 'Внёс обе правки (дописано).' };
    const again = await answers.frame('s3');
    expect(again).toMatchObject({ kind: 'review', state: 'idle', at: 110, version });
    const res = await answers.press({ id: 's3', version, picks: [], notes: 'ок, дальше' });
    expect(res.status).toBe(200);
    expect(res.body.result).toBe('sent');
    expect(sent).toEqual([[44, 'ок, дальше', true], [44, '\r', false]]);
    expect(res.body.frame).toMatchObject({ id: 's3', kind: 'none', reason: 'ответ отправлен' });
  });

  it('после отправки — none «ответ отправлен», повтор не печатается, в waiting нет', async () => {
    const { answers, world, sent } = reviewSetup();
    const { version } = await answers.frame('s3');
    await answers.press({ id: 's3', version, picks: [], notes: 'ок' });
    world.time += REPLY_HOLD_MS + 1;
    const after = await answers.frame('s3');
    expect(after).toMatchObject({ kind: 'none', reason: 'ответ отправлен' });
    expect(ids(after)).not.toContain('s3');
    const res = await answers.press({ id: 's3', version: after.version, picks: [], notes: 'ок' });
    expect(res.body).toMatchObject({ result: 'refused', reason: 'ответ отправлен' });
    expect(sent).toHaveLength(2);
  });

  // Конец нового хода — другое сообщение; идущий ход — ответ встаёт в очередь.
  it.each([
    ['новый ход кончился', { turnAt: 600 }, 409, []],
    ['агент работает уже новым ходом', { state: 'active', turnAt: 600 }, 200, [[44, 'ок', true], [44, '\r', false]]],
  ])('сменилось до печати: %s', async (_name, over, status, typed) => {
    const { answers, world, sent } = reviewSetup();
    const { version } = await answers.frame('s3');
    world.fresh.gamma = { ...world.found.gamma, ...over };
    const res = await answers.press({ id: 's3', version, picks: [], notes: 'ок' });
    expect(res.status).toBe(status);
    expect(sent).toEqual(typed);
  });

  it('поле ввода не пустое — refused, ничего не напечатано', async () => {
    const { answers, world, sent } = reviewSetup();
    const { version } = await answers.frame('s3');
    world.screens[44] = choicesScreen('черновик', 'Внёс обе правки.');
    const res = await answers.press({ id: 's3', version, picks: [], notes: 'ок' });
    expect(res.body).toMatchObject({ result: 'refused', reason: 'поле ввода не пустое' });
    expect(sent).toEqual([]);
  });

  it('просмотрена между кадром и нажатием — нажатие всё равно проходит', async () => {
    const { answers, world } = reviewSetup();
    const { version } = await answers.frame('s3');
    world.rows[2].agentSeen = true;
    const res = await answers.press({ id: 's3', version, picks: [], notes: 'ок' });
    expect(res.body.result).toBe('sent');
  });

  it('picks у готовой — 400, версия не сгорает; notes с / — 400', async () => {
    const { answers, sent } = reviewSetup();
    const { version } = await answers.frame('s3');
    expect((await answers.press({ id: 's3', version, picks: [{ n: 1, letter: 'a' }], notes: 'ок' })).status).toBe(400);
    const command = await answers.press({ id: 's3', version, picks: [], notes: '/clear' });
    expect(command).toEqual({ status: 400, body: { error: 'Reply starts with /: Claude Code would run it as a command. Turn on "Allow replies starting with /" in the picker settings (Answers), or rephrase it.' } });
    expect((await answers.press({ id: 's3', version, picks: [], notes: '  !ls' })).body.error).toMatch(/^Reply starts/);
    expect((await answers.press({ id: 's3', version, picks: [], notes: 'ок' })).body.result).toBe('sent');
    expect(sent).toHaveLength(2);
  });

  it('по http отказ на / у готовой не предлагает выбрать вариант: вариантов нет', async () => {
    const { answers, sent } = reviewSetup();
    const server = startHttpServer({ router: {}, port: 0, log: () => {}, sessionAnswers: answers });
    await new Promise((resolve) => server.once('listening', resolve));
    try {
      const url = `http://127.0.0.1:${server.address().port}/claude-wt/session-answers/press`;
      const { version } = await answers.frame('s3');
      const press = async (v) => (await fetch(url, {
        method: 'POST', body: JSON.stringify({ id: 's3', version: v, picks: [], notes: '/clear' }),
      })).json();
      expect((await press(version)).error).toMatch(/^Reply starts with \/.*, or rephrase it\.$/);
      // Кадра этой сессии служба не помнит (перезапуск) — вариантов тоже не обещаем.
      expect(badPressBody({ id: 'x', version: 'v', picks: [], notes: '/clear' })).toMatch(/^Reply /);
      expect(sent).toEqual([]);
    } finally { server.close(); }
  });

  it('кадр dialog не изменился: те же поля, без text и notesOk', async () => {
    const { answers, world } = setup();
    world.found.alpha = {
      sessionId: 's1', title: 'alpha', state: 'active', choices: null, question: true, questionText: 'Какой фрукт выбрать для теста?', turnAt: 5,
    };
    world.screens[42] = DIALOG;
    expect(await answers.frame('s1')).toEqual({
      version: expect.any(String), id: 's1', name: 'alpha', state: 'active', at: 200, kind: 'dialog',
      dialog: { question: 'Какой фрукт выбрать для теста?', options: [{ n: 1, text: 'Яблоко' }, { n: 2, text: 'Груша' }, { n: 3, text: 'Слива' }] },
      history: null,
      waiting: [{ id: 's2', name: 'beta' }, { id: 's1', name: 'alpha' }],
    });
  });
});

// По умолчанию обе ждут, самая давняя — beta (окно 20); alpha (окно 10) вторая.
describe('createSessionAnswers: кадр по hwnd окна', () => {
  const byHwnd = (answers, hwnd) => answers.frame(undefined, { hwnd });
  const ids = (frame) => frame.waiting.map((w) => w.id);

  it('frame by hwnd shows that window\'s session first', async () => {
    const { answers } = setup();
    const got = await byHwnd(answers, 10);
    expect(got).toMatchObject({ id: 's1', kind: 'choices', active: true });
    expect(ids(got)).toEqual(['s2', 's1']);
  });

  const work = (world, over = {}) => {
    Object.assign(world.rows[0], { agentState: 'active', agentAsks: false });
    Object.assign(world.found.alpha, { state: 'active', choices: null, ...over });
  };

  it('frame by hwnd shows a working session, not the waiting one', async () => {
    const { answers, world } = setup();
    work(world);
    const got = await byHwnd(answers, 10);
    expect(got).toMatchObject({ id: 's1', kind: 'none', reason: 'агент работает', notesOk: true, active: true });
    expect(ids(got)).toEqual(['s2']);
  });

  it('frame by hwnd shows a working session when nobody waits', async () => {
    const { answers, world } = setup();
    work(world);
    world.rows.splice(1);
    const got = await byHwnd(answers, 10);
    expect(got).toMatchObject({ id: 's1', reason: 'агент работает', active: true, waiting: [] });
  });

  it.each([
    ['работает Codex', 'агент работает', ({ world }) => work(world, { vendor: 'codex', source: 'codex-choices', turnId: 't1' })],
    ['работает с тёзкой', 'у сессии есть тёзка, окно не однозначно', ({ world }) => {
      work(world);
      world.rows.push(row('s3', 'alpha', 30, { agentState: 'active', agentAsks: false }));
    }],
    ['ответ отправлен', 'ответ отправлен', async ({ answers }) => {
      const { version } = await answers.frame('s1');
      // state.json ещё держит прежние вопросы.
      await answers.press({ id: 's1', version, picks: [{ n: 1, letter: 'a' }, { n: 2, letter: 'b' }] });
    }],
    ['открыт диалог разрешения', 'диалог разрешения не поддерживается', ({ world }) => work(world, { question: true, questionText: '' })],
  ])('frame by hwnd falls back: %s', async (_name, reason, arrange) => {
    const ctx = setup();
    await arrange(ctx);
    expect(await ctx.answers.frame('s1')).toMatchObject({ kind: 'none', reason });
    const got = await byHwnd(ctx.answers, 10);
    expect(got.id).toBe('s2');
    expect(got).not.toHaveProperty('active');
  });

  it('frame by hwnd opens a seen ready session', async () => {
    const { answers, world } = setup();
    Object.assign(world.rows[0], { agentSeen: true, agentAsks: false });
    Object.assign(world.found.alpha, { choices: null, turnAt: 200.1, summary: 'Finished' });
    const got = await byHwnd(answers, 10);
    expect(got).toMatchObject({ id: 's1', kind: 'review', text: 'Finished', active: true });
    expect(ids(got)).toEqual(['s2']);
  });

  it('id wins over hwnd', async () => {
    const { answers } = setup();
    const got = await answers.frame('s1', { hwnd: 20 });
    expect(got.id).toBe('s1');
    expect(got).not.toHaveProperty('active');
  });

  it('unknown hwnd', async () => {
    const { answers } = setup();
    const got = await byHwnd(answers, 999);
    expect(got.id).toBe('s2');
    expect(got).not.toHaveProperty('active');
  });

  // Пикер после «непросмотрено» перечитывает кадр по id и жмёт по его версии.
  it('active не меняет версию кадра', async () => {
    const { answers } = setup();
    const active = await byHwnd(answers, 10);
    const same = await answers.frame('s1');
    expect(same.version).toBe(active.version);
  });
});

describe('createSessionAnswers: история ответов', () => {
  const questions = (id, at) => ({ id, at, kind: 'questions', message: 'Текст над вопросами', ...ASKED.c1 });
  const marked = (id, at) => ({ id, at, kind: 'marked', text: 'Итог задачи' });
  const picks = [{ n: 1, letter: 'a' }, { n: 2, letter: 'b' }];

  // s1 готова без вопросов: ход с вопросами был раньше и ушёл с экрана.
  function historySetup(items = [questions('q0', 150)]) {
    const ctx = setup({ readAnswer: () => 'Жду ответа.' });
    const { world } = ctx;
    Object.assign(world.found.alpha, { choices: null, turnAt: 180, summary: 'Жду ответа.' });
    world.rows[0].agentAsks = false;
    world.screens[42] = choicesScreen('', 'Жду ответа.');
    world.items = { s1: items };
    world.progress = { s1: { humanAt: 100 } };
    return ctx;
  }
  const pressItem = async (ctx, over = {}) => {
    const frame = await ctx.answers.frame('s1', { entry: 'q0' });
    over.before?.(ctx.world);
    return ctx.answers.press({ id: 's1', entry: 'q0', version: frame.version, picks });
  };

  it('по умолчанию — открытые вопросы, а не короткий хвост', async () => {
    const { answers } = historySetup();
    const frame = await answers.frame('s1');
    expect(frame).toMatchObject({
      kind: 'choices', entry: 'q0', notesOk: true, message: 'Текст над вопросами',
      history: { index: 1, total: 2, prev: null, next: 'live', at: 150, kind: 'questions', id: 'q0' },
    });
    expect(frame).not.toHaveProperty('readOnly');
    expect(frame.questions[0]).toEqual({
      n: 1, text: 'Поставить обход?', options: [{ letter: 'a', text: 'Да (рекомендую)' }, { letter: 'b', text: 'Нет' }], recommended: 'a',
    });
    expect(await answers.frame('s1', { entry: 'live' })).toMatchObject({
      kind: 'review', entry: 'live', text: 'Жду ответа.', history: { index: 2, total: 2, prev: 'q0', next: null, id: null },
    });
  });

  it('press пункта печатает 1a 2b без метки на экране и закрывает пункт', async () => {
    const ctx = historySetup();
    const res = await pressItem(ctx);
    expect(res.body.result).toBe('sent');
    expect(ctx.sent).toEqual([[42, '1a 2b', true], [42, '\r', false]]);
    // Живой хвост после ответа на пункт тоже отвечен: вторую реплику он не берёт.
    expect(res.body.frame).toMatchObject({ entry: 'live', kind: 'none', reason: 'ответ отправлен' });
    // Хук ещё не сдвинул humanAt, а пункт уже только для чтения.
    expect(await ctx.answers.frame('s1', { entry: 'q0' })).toMatchObject({ readOnly: true, reason: ANSWERED });
  });

  it.each([
    ['непустое поле', (w) => { w.screens[42] = choicesScreen('черновик'); }, 'поле ввода не пустое'],
    ['чужое hwnd', (w) => { w.windows[11] = { ...w.windows[10], processId: 42 }; w.rows[0].windowId = 11; }, 'окно сессии сменилось'],
    ['тёзка', (w) => { w.windows[30] = { path: WEZ, processId: 44, title: 'alpha' }; }, 'у сессии есть тёзка, окно не однозначно'],
    ['диалог', (w) => { Object.assign(w.found.alpha, { state: 'active', question: true }); }, 'открыт диалог в окне сессии'],
  ])('press пункта, %s — refused', async (_name, before, reason) => {
    const ctx = historySetup();
    const res = await pressItem(ctx, { before });
    expect(res.body).toMatchObject({ result: 'refused', reason, frame: { entry: 'q0' } });
    expect(ctx.sent).toEqual([]);
  });

  it('humanAt сдвинулся после кадра — stale, ничего не напечатано', async () => {
    const ctx = historySetup();
    const res = await pressItem(ctx, { before: (w) => { w.progress.s1.humanAt = 160; } });
    expect(res.status).toBe(409);
    expect(res.body.frame).toMatchObject({ entry: 'q0', readOnly: true, reason: ANSWERED });
    expect(res.body.frame).not.toHaveProperty('notesOk');
    expect(ctx.sent).toEqual([]);
  });

  it('повторное нажатие той же версии — 409', async () => {
    const ctx = historySetup();
    const frame = await ctx.answers.frame('s1');
    const body = { id: 's1', entry: 'q0', version: frame.version, picks };
    await ctx.answers.press(body);
    expect((await ctx.answers.press(body)).status).toBe(409);
    expect(ctx.sent).toHaveLength(2);
  });

  it('новая история не меняет version; версии live и пункта живут независимо', async () => {
    const ctx = historySetup([]);
    const before = await ctx.answers.frame('s1');
    ctx.world.items.s1 = [questions('q0', 150)];
    const item = await ctx.answers.frame('s1', { entry: 'q0' });
    const after = await ctx.answers.frame('s1', { entry: 'live' });
    expect(after.version).toBe(before.version);
    expect(item.version).not.toBe(after.version);
    expect((await ctx.answers.press({ id: 's1', entry: 'q0', version: item.version, picks })).body.result).toBe('sent');
  });

  it('press без entry — это live', async () => {
    const ctx = historySetup();
    const item = await ctx.answers.frame('s1');
    expect((await ctx.answers.press({ id: 's1', version: item.version, picks })).status).toBe(409);
  });

  it('ответ на live закрывает прежние пункты', async () => {
    const ctx = historySetup();
    const frame = await ctx.answers.frame('s1', { entry: 'live' });
    const res = await ctx.answers.press({ id: 's1', version: frame.version, picks: [], notes: 'дальше' });
    expect(res.body.result).toBe('sent');
    expect(await ctx.answers.frame('s1', { entry: 'q0' })).toMatchObject({ readOnly: true, reason: ANSWERED });
  });

  it('старые вопросы под новыми — только чтение и refused', async () => {
    const ctx = historySetup([questions('q0', 150), questions('q1', 160)]);
    expect(await ctx.answers.frame('s1', { entry: 'q0' })).toMatchObject({ readOnly: true, reason: NEWER });
    const res = await pressItem(ctx);
    expect(res.body).toMatchObject({ result: 'refused', reason: NEWER });
    expect(ctx.sent).toEqual([]);
  });

  it('итог: ответ только notes', async () => {
    const ctx = historySetup([marked('m1', 150)]);
    const frame = await ctx.answers.frame('s1');
    expect(frame).toMatchObject({ kind: 'review', entry: 'm1', text: 'Итог задачи', textFrom: 'answer', notesOk: true });
    const base = { id: 's1', entry: 'm1', version: frame.version };
    expect((await ctx.answers.press({ ...base, picks })).status).toBe(400);
    expect((await ctx.answers.press({ ...base, picks: [], notes: 'принято' })).body.result).toBe('sent');
    expect(ctx.sent).toEqual([[42, 'принято', true], [42, '\r', false]]);
  });

  it('живые вопросы из того же сообщения — live с id пункта', async () => {
    const { answers, world } = setup();
    world.items = { s1: [questions('c1', 150)] };
    expect(await answers.frame('s1')).toMatchObject({ kind: 'choices', entry: 'live', history: { total: 1, id: 'c1' } });
  });

  it('окно хоткея с открытым пунктом получает свой кадр, когда живой — none', async () => {
    const { answers, world } = setup();
    world.items = { s1: [questions('c1', 150)] };
    world.screens[42] = choicesScreen('черновик');
    const frame = await answers.frame(undefined, { hwnd: 10 });
    expect(frame).toMatchObject({ id: 's1', active: true, entry: 'c1', kind: 'choices' });
  });

  it('окна нет — пункт читается, только чтение', async () => {
    const ctx = historySetup();
    delete ctx.world.windows[10];
    expect(await ctx.answers.frame('s1', { entry: 'q0' }))
      .toMatchObject({ kind: 'choices', entry: 'q0', readOnly: true, reason: 'окна нет' });
  });

  it.each([['agy', 'agy'], ['codex', 'codex-choices']])('живая %s с историей сохраняет реальный vendor на itemSeen (без compactOk, / отклонён)', async (vendor, source) => {
    const ctx = historySetup([marked('m1', 150)]);
    ctx.world.rows[0].vendor = vendor;
    Object.assign(ctx.world.found.alpha, { vendor, source, turnId: 't1' });
    ctx.world.screen = (text) => (vendor === 'agy' ? agyScreen(text, LINE) : codexScreen(text, LINE));
    ctx.world.screens[42] = ctx.world.screen('');
    const frame = await ctx.answers.frame('s1');
    expect(frame).toMatchObject({ kind: 'review', entry: 'm1', notesOk: true });
    expect(frame).not.toHaveProperty('compactOk');
    const res = await ctx.answers.press({ id: 's1', entry: 'm1', version: frame.version, picks: [], notes: '/help', allowCommands: true });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/not supported for (Antigravity|Codex)/);
    expect(ctx.sent).toEqual([]);
  });

  it.each([
    ['codex', 'codex-choices', { turnId: 't1', turnAt: 200 }, { turnId: 't2', turnAt: 300 }],
    ['agy', 'agy', { turnId: '', turnAt: 200 }, { turnId: '', turnAt: 300 }],
  ])('живая %s с историей: обычный ответ проходит на двух ходах подряд (turnId/turnAt сохраняются в itemSeen)', async (vendor, source, firstTurn, secondTurn) => {
    const ctx = historySetup([marked('m1', 150)]);
    ctx.world.rows[0].vendor = vendor;
    ctx.world.rows[0].agentAsks = false;
    ctx.world.screen = (text) => (vendor === 'agy' ? agyScreen(text, LINE) : codexScreen(text, LINE));
    ctx.world.screens[42] = ctx.world.screen('');

    Object.assign(ctx.world.found.alpha, { vendor, source, choices: null, ...firstTurn });
    const f1 = await ctx.answers.frame('s1');
    expect(f1).toMatchObject({ kind: 'review', entry: 'm1', notesOk: true });
    const r1 = await ctx.answers.press({ id: 's1', entry: 'm1', version: f1.version, picks: [], notes: 'принято 1' });
    expect(r1.body.result).toBe('sent');
    expect(ctx.sent).toEqual([[42, 'принято 1', true], [42, '\r', false]]);

    ctx.world.progress.s1 = { humanAt: 250 };
    ctx.world.items.s1.push(marked('m2', 300));
    Object.assign(ctx.world.found.alpha, { vendor, source, choices: null, ...secondTurn });
    const f2 = await ctx.answers.frame('s1');
    expect(f2).toMatchObject({ kind: 'review', entry: 'm2', notesOk: true });
    const r2 = await ctx.answers.press({ id: 's1', entry: 'm2', version: f2.version, picks: [], notes: 'принято 2' });
    expect(r2.body.result).toBe('sent');
    expect(ctx.sent).toEqual([
      [42, 'принято 1', true], [42, '\r', false],
      [42, 'принято 2', true], [42, '\r', false],
    ]);
  });

  it.each([['agy', 'agy'], ['codex', 'codex-choices']])('живая %s с историей (окна нет, fallback по r.vendor/source) сохраняет vendor и отклоняет /', async (vendor, source) => {
    const ctx = historySetup([marked('m1', 150)]);
    ctx.world.progress.s1 = { source, humanAt: 100 };
    ctx.world.rows[0].vendor = vendor;
    delete ctx.world.windows[10];
    const frame = await ctx.answers.frame('s1', { entry: 'm1' });
    expect(frame).toMatchObject({ kind: 'review', entry: 'm1', readOnly: true });
    expect(frame).not.toHaveProperty('compactOk');
    const res = await ctx.answers.press({ id: 's1', entry: 'm1', version: frame.version, picks: [], notes: '/help', allowCommands: true });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/not supported for (Antigravity|Codex)/);
  });
});

// Claude Code посреди хода сам ставит отправленный с Enter промпт в очередь.
describe('createSessionAnswers: ответ работающей сессии', () => {
  const questions = (id, at) => ({ id, at, kind: 'questions', message: 'Текст над вопросами', ...ASKED.c1 });
  const marked = (id, at) => ({ id, at, kind: 'marked', text: 'Итог задачи' });
  const picks = [{ n: 1, letter: 'a' }, { n: 2, letter: 'b' }];
  // Ход идёт: вопросов в state.json нет, на экране метки прошлого ответа нет.
  const work = (world, over = {}) => {
    world.found.alpha = { ...world.found.alpha, state: 'active', choices: null, turnAt: 500, ...over };
    world.screens[42] = choicesScreen('', 'Работаю над задачей.');
  };
  const busySetup = (deps) => {
    const ctx = setup(deps);
    work(ctx.world);
    return ctx;
  };
  const say = (ctx, version, notes = 'привет', over = {}) => (
    ctx.answers.press({ id: 's1', version, picks: [], notes, ...over }));
  const typed = (text) => [[42, text, true], [42, '\r', false]];

  it('кадр работающей Claude Code — none с notesOk, экран не читается', async () => {
    const { answers, wezterm } = busySetup();
    const frame = await answers.frame('s1');
    expect(frame).toMatchObject({ kind: 'none', reason: 'агент работает', notesOk: true });
    expect(wezterm.getText).not.toHaveBeenCalledWith(42, expect.anything());
  });

  it.each([['codex', 'codex-choices'], ['agy', 'agy']])('у %s при работе отказ без notesOk', async (vendor, source) => {
    const ctx = setup();
    work(ctx.world, { vendor, source, turnId: 't1' });
    const frame = await ctx.answers.frame('s1');
    expect(frame).toMatchObject({ kind: 'none', reason: 'агент работает' });
    expect(frame).not.toHaveProperty('notesOk');
    expect((await say(ctx, frame.version)).body.result).toBe('refused');
    expect(ctx.sent).toEqual([]);
  });

  it('notes печатаются с Enter, queued; сразу второе сообщение тоже уходит', async () => {
    const ctx = busySetup();
    const res = await say(ctx, (await ctx.answers.frame('s1')).version);
    expect(res.body).toMatchObject({ result: 'sent', queued: true });
    expect(res.body.frame).toMatchObject({ kind: 'none', reason: 'агент работает', notesOk: true });
    const second = await say(ctx, res.body.frame.version, 'и ещё');
    expect(second.body).toMatchObject({ result: 'sent', queued: true });
    expect(ctx.sent).toEqual([...typed('привет'), ...typed('и ещё')]);
  });

  it('нажатие в очередь работающей читает список мимо кеша', async () => {
    const ctx = busySetup();
    const { version } = await ctx.answers.frame('s1');
    ctx.winMan.claudeWtSessions.mockClear();
    expect((await say(ctx, version)).body).toMatchObject({ result: 'sent', queued: true });
    const calls = ctx.winMan.claudeWtSessions.mock.calls;
    expect(calls.length).toBeGreaterThan(1);
    for (const [opts] of calls) expect(opts).toEqual({ openOnly: true, oneOff: true });
  });

  it('бледная подсказка очереди в поле — пустое поле', async () => {
    const ctx = busySetup();
    expect(QUEUED).toContain(QUEUE_HINT);
    ctx.world.screen = (text) => (text ? QUEUED.replace(QUEUE_HINT, `\x1b[0m${text}`) : QUEUED);
    ctx.world.screens[42] = QUEUED;
    expect((await say(ctx, (await ctx.answers.frame('s1')).version)).body).toMatchObject({ result: 'sent', queued: true });
    // Те же слова не бледным — чужой черновик.
    ctx.world.screens[42] = QUEUED.replace(QUEUE_HINT, '\x1b[0mPress up to edit queued messages');
    const res = await say(ctx, (await ctx.answers.frame('s1')).version);
    expect(res.body).toMatchObject({ result: 'refused', reason: 'поле ввода не пустое' });
    expect(ctx.sent).toEqual(typed('привет'));
  });

  it('picks на кадре работающей — 400, ничего не напечатано', async () => {
    const ctx = busySetup();
    const res = await say(ctx, (await ctx.answers.frame('s1')).version, 'привет', { picks });
    expect(res.status).toBe(400);
    expect(ctx.sent).toEqual([]);
  });

  it('без работы queued нет', async () => {
    const { answers } = setup();
    const res = await answers.press({ id: 's1', version: (await answers.frame('s1')).version, picks });
    expect(res.body.result).toBe('sent');
    expect(res.body).not.toHaveProperty('queued');
  });

  it('отправка с кадра работающей не помечает вопросы и пункты отвеченными', async () => {
    const ctx = setup();
    const { answers, world } = ctx;
    world.items = { s1: [questions('c1', 150)] };
    world.progress = { s1: { humanAt: 100 } };
    const before = world.found.alpha;
    work(world);
    expect((await say(ctx, (await answers.frame('s1')).version)).body.result).toBe('sent');
    world.found.alpha = before;
    world.screens[42] = choicesScreen('');
    const frame = await answers.frame('s1');
    expect(frame.kind).toBe('choices');
    expect(frame).not.toHaveProperty('readOnly');
  });

  // Кадр снят до работы; к нажатию агент уже занят.
  const before = async (items, over = {}, entry) => {
    const ctx = setup({ readAnswer: () => 'Жду ответа.' });
    const { world } = ctx;
    Object.assign(world.found.alpha, { turnAt: 500, ...over });
    world.items = { s1: items };
    world.progress = { s1: { humanAt: 100 } };
    const frame = await ctx.answers.frame('s1', entry ? { entry } : {});
    const press = (body) => ctx.answers.press({ id: 's1', version: frame.version, ...(entry ? { entry } : {}), ...body });
    return { ...ctx, frame, press };
  };

  it('кадр choices, вопросы последние и без ответа: 1a 2b и notes в очередь, пункт отвечен', async () => {
    const ctx = await before([questions('c1', 150)]);
    expect(ctx.frame.kind).toBe('choices');
    work(ctx.world);
    const res = await ctx.press({ picks, notes: 'ещё' });
    expect(res.body).toMatchObject({ result: 'sent', queued: true });
    expect(ctx.sent).toEqual(typed('1a 2b\n\nещё'));
    expect(await ctx.answers.frame('s1', { entry: 'c1' })).toMatchObject({ readOnly: true, reason: ANSWERED });
  });

  it('пункт истории, снятый до работы: 1a 2b в очередь', async () => {
    const ctx = await before([questions('q0', 150)], { choices: null }, 'q0');
    work(ctx.world);
    const res = await ctx.press({ picks });
    expect(res.body).toMatchObject({ result: 'sent', queued: true });
    expect(ctx.sent).toEqual(typed('1a 2b'));
    expect(await ctx.answers.frame('s1', { entry: 'q0' })).toMatchObject({ readOnly: true, reason: ANSWERED });
  });

  it('пункт истории, открытый во время работы, отвечается', async () => {
    const ctx = busySetup();
    ctx.world.items = { s1: [questions('q0', 150)] };
    ctx.world.progress = { s1: { humanAt: 100 } };
    const frame = await ctx.answers.frame('s1', { entry: 'q0' });
    expect(frame).toMatchObject({ kind: 'choices', entry: 'q0', notesOk: true });
    expect(frame).not.toHaveProperty('readOnly');
    const res = await ctx.answers.press({ id: 's1', entry: 'q0', version: frame.version, picks });
    expect(res.body).toMatchObject({ result: 'sent', queued: true });
  });

  it.each([
    ['humanAt позже пункта', (w) => { w.progress.s1.humanAt = 160; }],
    ['есть вопросы новее', (w) => { w.items.s1 = [questions('c1', 150), questions('q1', 160)]; }],
    ['пункта с этим choices.id нет', (w) => { w.items.s1 = [questions('q9', 150)]; }],
    ['в state.json чужие вопросы', (w) => { w.found.alpha.choices = choices('c9'); }],
  ])('кадр choices при работе, %s — 409, ничего не напечатано', async (_name, change) => {
    const ctx = await before([questions('c1', 150)]);
    work(ctx.world);
    change(ctx.world);
    expect((await ctx.press({ picks })).status).toBe(409);
    expect(ctx.sent).toEqual([]);
  });

  it.each([
    ['готовой', [], undefined],
    ['пункта-итога', [marked('m1', 150)], 'm1'],
  ])('кадр %s, снятый до работы: notes в очередь', async (_name, items, entry) => {
    const ctx = await before(items, { choices: null }, entry);
    expect(ctx.frame.kind).toBe('review');
    work(ctx.world);
    const res = await ctx.press({ picks: [], notes: 'дальше' });
    expect(res.body).toMatchObject({ result: 'sent', queued: true });
    expect(ctx.sent).toEqual(typed('дальше'));
  });

  it('ответ готовой в очередь не закрывает следующий конец того же хода', async () => {
    const ctx = await before([], { choices: null });
    const review = ctx.world.found.alpha;
    work(ctx.world);
    expect((await ctx.press({ picks: [], notes: 'дальше' })).body.result).toBe('sent');
    ctx.world.found.alpha = review;
    ctx.world.time += REPLY_HOLD_MS;
    expect(await ctx.answers.frame('s1', { entry: 'live' })).toMatchObject({ kind: 'review' });
  });

  // `turnAt` двигают и письма других сессий: снятый до работы кадр он не закрывает.
  it('кадр готовой при работе, ход уже новый — в очередь', async () => {
    const ctx = await before([], { choices: null });
    work(ctx.world, { turnAt: 600 });
    const res = await ctx.press({ picks: [], notes: 'дальше' });
    expect(res.body).toMatchObject({ result: 'sent', queued: true });
    expect(ctx.sent).toEqual(typed('дальше'));
  });

  it('кадр готовой: работа с новым ходом началась во время вставки — Enter нажат', async () => {
    const ctx = await before([], { choices: null });
    ctx.world.onSend = (text) => { if (text !== '\r') Object.assign(ctx.world.found.alpha, { state: 'active', turnAt: 600 }); };
    const res = await ctx.press({ picks: [], notes: 'дальше' });
    expect(res.body).toMatchObject({ result: 'sent', queued: true });
    expect(ctx.sent).toEqual(typed('дальше'));
  });

  it('кадр готовой при работе: двойной Enter печатает один раз', async () => {
    const ctx = await before([], { choices: null });
    work(ctx.world, { turnAt: 600 });
    const body = { picks: [], notes: 'дальше' };
    const [a, b] = await Promise.all([ctx.press(body), ctx.press(body)]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    expect((await ctx.press(body)).status).toBe(409);
    expect(ctx.sent).toEqual(typed('дальше'));
  });

  it('кадр готовой при работе, новое значимое сообщение — 409, ничего не напечатано', async () => {
    const ctx = await before([], { choices: null });
    work(ctx.world, { turnAt: 600 });
    ctx.world.items.s1 = [marked('m2', 170)];
    expect((await ctx.press({ picks: [], notes: 'дальше' })).status).toBe(409);
    expect(ctx.sent).toEqual([]);
  });

  it.each([
    ['idle', (w) => { w.found.alpha = { ...w.found.alpha, state: 'idle' }; }],
    ['review', (w) => { w.found.alpha = { ...w.found.alpha, state: 'review' }; }],
    ['вопросы', (w) => { w.found.alpha = { ...w.found.alpha, state: 'review', choices: choices('c9') }; }],
    ['новое значимое сообщение', (w) => { w.items = { s1: [marked('m2', 170)] }; }],
  ])('кадр работающей, к нажатию %s — 409, ничего не напечатано', async (_name, change) => {
    const ctx = busySetup();
    const { version } = await ctx.answers.frame('s1');
    change(ctx.world);
    const res = await say(ctx, version);
    expect(res.status).toBe(409);
    expect(ctx.sent).toEqual([]);
  });

  // Claude Code забрал из очереди прошлое сообщение посреди хода: `turnAt` сдвинулся.
  it('кадр работающей: turnAt сдвинулся — версия та же, sent', async () => {
    const ctx = busySetup();
    const { version } = await ctx.answers.frame('s1');
    ctx.world.found.alpha.turnAt = 600;
    expect((await ctx.answers.frame('s1')).version).toBe(version);
    expect((await say(ctx, version)).body).toMatchObject({ result: 'sent', queued: true });
    expect(ctx.sent).toEqual(typed('привет'));
  });

  it('кадр работающей: turnAt сдвинулся во время вставки — Enter нажат', async () => {
    const ctx = busySetup();
    const { version } = await ctx.answers.frame('s1');
    ctx.world.onSend = (text) => { if (text !== '\r') ctx.world.found.alpha.turnAt = 600; };
    expect((await say(ctx, version)).body).toMatchObject({ result: 'sent', queued: true });
    expect(ctx.sent).toEqual(typed('привет'));
  });

  it('кадр работающей: новый пункт истории — новая версия, по старой 409', async () => {
    const ctx = busySetup();
    const { version } = await ctx.answers.frame('s1');
    ctx.world.items = { s1: [marked('m2', 170)] };
    expect((await ctx.answers.frame('s1')).version).not.toBe(version);
    expect((await say(ctx, version)).status).toBe(409);
    expect(ctx.sent).toEqual([]);
  });

  it('unclear в занятую сессию не запирает следующие отправки', async () => {
    const ctx = busySetup();
    ctx.world.lands = false;
    const res = await say(ctx, (await ctx.answers.frame('s1')).version);
    expect(res.body.result).toBe('unclear');
    ctx.world.lands = true;
    ctx.world.screens[42] = choicesScreen('');
    expect((await say(ctx, res.body.frame.version)).body.result).toBe('sent');
  });

  // Диалог разрешения открылся после вставки, state.json ещё `active`.
  const dialogOnEnter = (ctx) => {
    ctx.world.onSend = (text) => {
      if (text === '\r') { ctx.world.enterKept = true; ctx.world.screens[42] = DIALOG; }
    };
  };

  it('в очередь: после Enter поля ввода нет — unclear, не sent', async () => {
    const ctx = busySetup();
    const { version } = await ctx.answers.frame('s1');
    dialogOnEnter(ctx);
    const res = await say(ctx, version);
    expect(res.body.result).toBe('unclear');
    expect(res.body.reason).toMatch(/посмотрите на окно сессии/u);
    expect(res.body).not.toHaveProperty('queued');
  });

  it('без работы поле ввода после Enter пропало — sent, как раньше', async () => {
    const ctx = setup();
    const { version } = await ctx.answers.frame('s1');
    dialogOnEnter(ctx);
    expect((await ctx.answers.press({ id: 's1', version, picks })).body.result).toBe('sent');
  });

  it.each([
    ['поле ввода не пустое', (w) => { w.screens[42] = choicesScreen('черновик'); }],
    ['у сессии есть тёзка, окно не однозначно', (w) => { w.windows[30] = { path: WEZ, processId: 44, title: 'alpha' }; }],
    ['окно сессии сменилось', (w) => { w.windows[11] = { ...w.windows[10] }; w.rows[0].windowId = 11; }],
    ['открыт диалог в окне сессии', (w) => { Object.assign(w.found.alpha, { question: true, questionText: 'Какой фрукт?' }); }],
    ['открыт диалог в окне сессии', (w) => { Object.assign(w.found.alpha, { state: 'question' }); }],
  ])('кадр работающей: %s — refused, ничего не напечатано', async (reason, change) => {
    const ctx = busySetup();
    const { version } = await ctx.answers.frame('s1');
    change(ctx.world);
    const res = await say(ctx, version);
    expect(res.body).toMatchObject({ result: 'refused', reason });
    expect(ctx.sent).toEqual([]);
  });

  it('работа началась между вставкой и Enter — Enter нажат, queued', async () => {
    const ctx = await before([questions('c1', 150)]);
    ctx.world.onSend = (text) => { if (text !== '\r') Object.assign(ctx.world.found.alpha, { state: 'active', choices: null }); };
    const res = await ctx.press({ picks });
    expect(res.body).toMatchObject({ result: 'sent', queued: true });
    expect(ctx.sent).toEqual(typed('1a 2b'));
  });

  it('ход кончился между вставкой и Enter — Enter не нажат', async () => {
    const ctx = busySetup();
    const { version } = await ctx.answers.frame('s1');
    ctx.world.onSend = () => { ctx.world.found.alpha = { ...ctx.world.found.alpha, state: 'review' }; };
    expect((await say(ctx, version)).body.result).toBe('unclear');
    expect(ctx.sent).toEqual([[42, 'привет', true]]);
  });
});

describe('createSessionAnswers: самозакрытые сессии', () => {
  // Список — настоящим `closedUnread`, чтение файлов — в closed-answers.test.js.
  const NOW = 1000;
  const done = (id, over = {}) => ({ id, name: `demo-${id}`, at: 500, closedAt: 505, ...over });
  const marked = (id, at, text) => ({ id, at, kind: 'marked', text });
  function closedSetup(list, { live = true } = {}) {
    const closed = {
      unread: (rows) => closedUnread(list, { rows, nowSec: NOW }),
      find: (id) => list.find((i) => i.id === id) ?? null,
    };
    const ctx = setup({ closed });
    if (!live) ctx.world.rows = [];
    ctx.world.items = { c1: [marked('h1', 400, 'Придуманный прошлый итог'), marked('h2', 500, 'Придуманный итог')] };
    return ctx;
  }
  const gone = { id: 'c1', name: 'demo-c1', closed: true };

  it('waiting и кадр: живые, потом закрытые по at, с includeSeen и без', async () => {
    const { answers } = closedSetup([done('c2', { at: 600 }), done('c1')]);
    const ids = ['s2', 's1', 'c1', 'c2'];
    expect(answers.waiting().map((w) => w.id)).toEqual(ids);
    expect(answers.waiting().slice(2)).toEqual([gone, { id: 'c2', name: 'demo-c2', closed: true }]);
    expect((await answers.frame()).waiting.map((w) => w.id)).toEqual(ids);
    expect((await answers.frame(undefined, { includeSeen: true })).waiting.map((w) => w.id)).toEqual(ids);
  });

  it('живых нет — кадр первой закрытой по контракту, без экрана; имя из файла', async () => {
    const { answers, wezterm } = closedSetup([done('c1')], { live: false });
    expect(await answers.frame()).toEqual({
      version: expect.any(String), id: 'c1', name: 'demo-c1', state: '', at: 500, kind: 'review',
      text: 'Придуманный итог', textFrom: 'answer', readOnly: true, reason: 'сессия закрыта', closed: true,
      entry: 'h2', history: { index: 2, total: 2, prev: 'h1', next: null, at: 500, kind: 'marked', id: 'h2' },
      waiting: [gone],
    });
    expect(wezterm.getText).not.toHaveBeenCalled();
  });

  it('entry листает прошлые ответы, все только на чтение', async () => {
    const { answers, world } = closedSetup([done('c1')]);
    world.items.c1[0] = {
      id: 'h1', at: 400, kind: 'questions', questions: [{ n: 1, text: 'Да?', options: { a: 'Да', b: 'Нет' } }],
    };
    expect(await answers.frame('c1', { entry: 'h1' })).toMatchObject({
      kind: 'choices', readOnly: true, reason: 'сессия закрыта', closed: true, entry: 'h1',
      history: { index: 1, total: 2, prev: null, next: 'h2' },
    });
    expect((await answers.frame('c1', { entry: 'gone' })).entry).toBe('h2');
  });

  it('истории нет — кадр none, но закрытый: q есть что убрать', async () => {
    const { answers, world } = closedSetup([done('c1')], { live: false });
    world.items = {};
    expect(await answers.frame('c1')).toMatchObject({
      kind: 'none', closed: true, readOnly: true, reason: 'сессия закрыта', name: 'demo-c1', history: null,
    });
  });

  it('press на закрытую — refused, ничего не напечатано', async () => {
    const { answers, sent } = closedSetup([done('c1')]);
    const { version, entry } = await answers.frame('c1');
    const res = await answers.press({ id: 'c1', version, entry, picks: [], notes: 'Придуманный ответ' });
    expect(res.body).toMatchObject({ result: 'refused', reason: 'сессия закрыта' });
    expect(sent).toEqual([]);
  });

  it('открытая снова — в очереди одна, живая, и кадр не закрытый', async () => {
    const { answers } = closedSetup([done('s1')]);
    expect(answers.waiting()).toEqual([{ id: 's2', name: 'beta' }, { id: 's1', name: 'alpha' }]);
    expect(await answers.frame('s1')).not.toHaveProperty('closed');
  });
});

describe('createSessionAnswers: ответ закрытой сессии', () => {
  const q = (id, at) => ({
    id, at, kind: 'questions',
    questions: [{ n: 1, text: 'Да?', options: { a: 'Да', b: 'Нет' } }, { n: 2, text: 'Куда?', options: { a: 'Сюда', b: 'Туда' } }],
  });
  const picks = [{ n: 1, letter: 'a' }, { n: 2, letter: 'b' }];
  const UNCONFIRMED = 'сессия не подтвердила ответ за 25 с: посмотрите на её окно';
  const STARTING = 'сессия запускается';
  const ALIVE = 'сессия, возможно, ещё работает, а окна нет: сессия не поднята';

  /** `c1` — закрытая сессия: сама (`self`) или с причиной «окна нет». `humanAt` двигает «хук» через `answersAfter` пауз. */
  function closedResume({ self = true, vendor = '', result = { ok: true, action: 'resume' }, answersAfter = 3 } = {}) {
    const closed = {
      unread: (rows) => closedUnread(self ? [{ id: 'c1', name: 'demo-c1', at: 500, closedAt: 505 }] : [], { rows, nowSec: 1000 }),
      find: (id) => (self && id === 'c1' ? { id: 'c1', name: 'demo-c1', at: 500, closedAt: 505 } : null),
    };
    const launches = [];
    const markSeen = vi.fn(async () => {});
    const markBackground = vi.fn();
    let pauses = 0;
    const ctx = setup({
      closed,
      markSeen,
      makeResume: ({ winMan, world }) => {
        world.dump = { c1: { cwd: '/p/demo', title: 'demo-c1', vendor, live: false } };
        world.progress = { c1: { humanAt: 100, updated: 450 } };
        winMan.claudeWtDumpSession = (id, { fresh = false } = {}) => (fresh && world.freshDump?.[id]) || world.dump[id] || null;
        winMan.resumeClaudeSession = vi.fn(async (opts) => {
          launches.push(opts);
          return result;
        });
        return createResumeAnswer({
          winMan,
          markBackground,
          now: () => world.time,
          sleep: async (ms) => {
            await world.gate;
            world.time += ms;
            pauses += 1;
            if (pauses === answersAfter) {
              world.progress.c1 = { humanAt: 600 };
              world.onConfirm?.();
            }
          },
          readProgress: (dir, id) => world.progress[id] ?? null,
        });
      },
    });
    if (!self) ctx.world.rows.push(row('c1', 'demo-c1', 0, { open: false, agentAsks: false }));
    ctx.world.items = { c1: [q('h1', 400), q('h2', 500)] };
    const text = () => Buffer.from(launches[0].promptB64, 'base64').toString('utf8');
    const send = (frame, over = {}) => ctx.answers.press({
      id: 'c1', version: frame.version, entry: frame.entry, picks, ...over,
    });
    return { ...ctx, launches, markSeen, markBackground, text, send };
  }

  describe('кадр', () => {
    it.each([['закрывшаяся сама', true], ['«окна нет»', false]])('%s: последний пункт — resumable', async (_name, self) => {
      const { answers, wezterm } = closedResume({ self });
      const frame = await answers.frame('c1');
      expect(frame).toMatchObject({ kind: 'choices', resumable: true, notesOk: true, entry: 'h2' });
      expect(frame).not.toHaveProperty('readOnly');
      expect(frame).not.toHaveProperty('reason');
      expect(frame.closed).toBe(self ? true : undefined);
      expect(wezterm.getText).not.toHaveBeenCalled();
    });

    it.each([['закрывшаяся сама', true], ['«окна нет»', false]])('%s без истории — none, только текстом', async (_name, self) => {
      const { answers, world } = closedResume({ self });
      world.items = {};
      expect(await answers.frame('c1')).toMatchObject({ kind: 'none', resumable: true, notesOk: true });
    });

    it('отвеченный последний пункт: страница по умолчанию — только текстом, сам пункт — для чтения', async () => {
      const { answers, world } = closedResume({ self: false });
      world.progress.c1 = { humanAt: 900 };
      expect(await answers.frame('c1')).toMatchObject({ kind: 'none', resumable: true, entry: 'live' });
      const item = await answers.frame('c1', { entry: 'h2' });
      expect(item).toMatchObject({ readOnly: true, reason: ANSWERED });
      expect(item).not.toHaveProperty('resumable');
    });

    it('отвеченные вопросы закрывшейся сама — для чтения', async () => {
      const { answers, world } = closedResume();
      world.progress.c1 = { humanAt: 900 };
      expect(await answers.frame('c1')).not.toHaveProperty('resumable');
    });

    it('нет ни в окнах, ни в самозакрытых: имя — title из дампа', async () => {
      const { answers, world } = closedResume({ self: false });
      world.rows.splice(world.rows.findIndex((r) => r.id === 'c1'), 1);
      expect(await answers.frame('c1')).toMatchObject({ resumable: true, name: 'demo-c1' });
    });

    it.each([['закрывшаяся сама', true], ['«окна нет»', false]])(
      '%s: сообщение, пришедшее после сборки кадра из истории, не считается показанным', async (_name, self) => {
        const { answers, world, launches, send } = closedResume({ self });
        const old = world.items.c1;
        let reads = 0;
        world.items = { get c1() { reads += 1; return reads > 1 ? [...old, q('h3', 700)] : old; } };
        const frame = await answers.frame('c1');
        expect(frame).toMatchObject({ entry: 'h2', resumable: true });
        expect((await send(frame)).status).toBe(409);
        expect(launches).toEqual([]);
      });

    it.each([['закрывшаяся сама', true], ['«окна нет»', false]])('%s: старый пункт — для чтения', async (_name, self) => {
      const { answers } = closedResume({ self });
      const frame = await answers.frame('c1', { entry: 'h1' });
      expect(frame).toMatchObject({ entry: 'h1', readOnly: true });
      expect(frame).not.toHaveProperty('resumable');
    });

    it.each([
      ['unknown vendor', { vendor: 'zzz' }],
      ['процесс жив', { live: true }],
      ['live неизвестен', { live: undefined }],
      ['местная сессия', { cwd: 'C:\\work\\demo' }],
    ])('%s — не resumable', async (_name, over) => {
      for (const self of [true, false]) {
        const { answers, world } = closedResume({ self });
        Object.assign(world.dump.c1, over);
        expect(await answers.frame('c1')).not.toHaveProperty('resumable');
      }
    });

    it.each(['agy', 'codex'])('self-closed %s: waiting с closed: true, кадр resumable, / отклонён с 400, обычный текст отправляется', async (vendor) => {
      const { answers, world, launches, text, send } = closedResume({ self: true, vendor });
      world.items = { c1: [{ id: 'm1', at: 500, kind: 'marked', text: 'Итог работы' }] };
      expect(answers.waiting()).toContainEqual({ id: 'c1', name: 'demo-c1', closed: true });
      const frame = await answers.frame('c1');
      expect(frame).toMatchObject({ kind: 'review', closed: true, resumable: true, notesOk: true, text: 'Итог работы' });
      expect(frame).not.toHaveProperty('readOnly');
      expect(frame).not.toHaveProperty('compactOk');
      const slash = await send(frame, { picks: [], notes: '/help', allowCommands: true });
      expect(slash.status).toBe(400);
      expect(slash.body.error).toMatch(/not supported for (Antigravity|Codex)/);
      expect(launches).toEqual([]);
      const ok = await send(frame, { picks: [], notes: 'Продолжай' });
      expect(ok.body).toMatchObject({ result: 'sent', resumed: true });
      expect(launches).toHaveLength(1);
      expect(text()).toBe('Продолжай');
    });

    it.each(['agy', 'codex'])('self-closed %s без истории: / всё равно отклонён с 400', async (vendor) => {
      const { answers, world, launches, send } = closedResume({ self: true, vendor });
      world.items = {};
      const frame = await answers.frame('c1');
      expect(frame).toMatchObject({ kind: 'none', closed: true, resumable: true, notesOk: true });
      const slash = await send(frame, { picks: [], notes: '/help', allowCommands: true });
      expect(slash.status).toBe(400);
      expect(slash.body.error).toMatch(/not supported for (Antigravity|Codex)/);
      expect(launches).toEqual([]);
    });

    it.each(['agy', 'codex'])('закрытая %s с историей без self-closed, открытой строки и progress.source: vendor берётся из дампа и / отклонён с 400', async (vendor) => {
      const { answers, world, launches, send } = closedResume({ self: false, vendor });
      world.rows.splice(world.rows.findIndex((r) => r.id === 'c1'), 1);
      world.items = { c1: [{ id: 'm1', at: 500, kind: 'marked', text: 'Итог работы' }] };
      world.progress = {};
      const frame = await answers.frame('c1');
      expect(frame).toMatchObject({ kind: 'review', resumable: true, notesOk: true, text: 'Итог работы' });
      expect(frame).not.toHaveProperty('compactOk');
      const slash = await send(frame, { picks: [], notes: '/help', allowCommands: true });
      expect(slash.status).toBe(400);
      expect(slash.body.error).toMatch(/not supported for (Antigravity|Codex)/);
      expect(launches).toEqual([]);
    });

    describe('lost: окно осталось, агента нет', () => {
      const lostFrame = (over) => {
        const ctx = closedResume({ self: false });
        ctx.world.rows.at(-1).windowId = 10;
        ctx.world.rows.at(-1).open = true;
        ctx.world.dump.c1 = { ...ctx.world.dump.c1, live: true, ...over };
        ctx.winMan.closeDeadWindow = vi.fn(async () => ({ closed: true }));
        return ctx;
      };

      it('кадр resumable, мёртвое окно не читается; Send закрывает его и поднимает', async () => {
        const ctx = lostFrame({ lost: true });
        const frame = await ctx.answers.frame('c1');
        expect(frame).toMatchObject({ resumable: true, notesOk: true });
        expect(ctx.wezterm.getText).not.toHaveBeenCalled();
        const res = await ctx.send(frame);
        expect(res.body.result).toBe('sent');
        expect(ctx.winMan.closeDeadWindow).toHaveBeenCalledWith({ id: 'c1', title: 'demo-c1' });
        expect(ctx.launches).toHaveLength(1);
        expect(ctx.sent).toEqual([]);
      });

      it('live: true без lost — по-прежнему не resumable', async () => {
        const ctx = lostFrame({});
        expect(await ctx.answers.frame('c1')).not.toHaveProperty('resumable');
      });
    });

    it('в окне сессии другая сессия — не resumable', async () => {
      const { answers, world } = closedResume({ self: false });
      world.rows.at(-1).windowId = 20;
      expect(await answers.frame('c1')).not.toHaveProperty('resumable');
    });
  });

  describe('нажатие', () => {
    it('sent после сдвига humanAt: тот же текст, что в окно, скрыто, просмотрено', async () => {
      const { answers, world, launches, markSeen, markBackground, text, send, sent } = closedResume();
      const started = world.time;
      const res = await send(await answers.frame('c1'), { notes: 'и ещё "это" $HOME' });
      expect(res.body).toMatchObject({ result: 'sent', resumed: true, frame: { kind: 'none', reason: 'ответ отправлен' } });
      expect(launches).toEqual([expect.objectContaining({ id: 'c1', cwd: '/p/demo', name: 'demo-c1', background: true })]);
      // Отметке — прежнее `updated`: старый state.json не сойдёт за старт.
      launches[0].markBackground('c1', 'demo-c1');
      expect(markBackground).toHaveBeenCalledWith('c1', 'demo-c1', { since: 450 });
      expect(text()).toBe('1a 2b\n\nи ещё "это" $HOME');
      expect(world.time - started).toBe(1500);
      expect(markSeen).toHaveBeenCalledWith('c1');
      expect(sent).toEqual([]);
    });

    it('новые вопросы, пришедшие за время ожидания, не считаются отвеченными', async () => {
      const { answers, world, send } = closedResume({ self: false });
      const frame = await answers.frame('c1');
      world.onConfirm = () => world.items.c1.push(q('h3', 700));
      expect((await send(frame)).body.result).toBe('sent');
      world.time += 60_000;
      expect(await answers.frame('c1')).toMatchObject({ kind: 'choices', entry: 'h3', resumable: true });
    });

    it('unclear через 25 с без подтверждения; кадр — «сессия запускается», не просмотрено', async () => {
      const { answers, world, markSeen, send } = closedResume({ answersAfter: 0 });
      const started = world.time;
      const res = await send(await answers.frame('c1'));
      expect(res.body).toMatchObject({ result: 'unclear', reason: UNCONFIRMED });
      expect(res.body.frame).toMatchObject({ kind: 'none', reason: STARTING });
      expect(res.body.frame).not.toHaveProperty('resumable');
      expect(world.time - started).toBe(25_000);
      expect(markSeen).not.toHaveBeenCalled();
    });

    it('текст длиннее 8192 байт — refused без запуска', async () => {
      const { answers, launches, send } = closedResume();
      const res = await send(await answers.frame('c1'), { picks: [], notes: 'ж'.repeat(4097) });
      expect(res.body).toMatchObject({ result: 'refused', reason: 'ответ длиннее 8192 байт' });
      expect(res.body.frame).toMatchObject({ resumable: true });
      expect(launches).toEqual([]);
    });

    it('двойной Send и Send после unclear — одно окно, через 60 с снова можно', async () => {
      const { answers, world, launches, send } = closedResume({ self: false, answersAfter: 0 });
      const item = await answers.frame('c1');
      const live = await answers.frame('c1', { entry: 'live' });
      expect(live).toMatchObject({ resumable: true });
      const [first, again, other] = await Promise.all([send(item), send(item), send(live, { picks: [], notes: 'привет' })]);
      expect(first.body.result).toBe('unclear');
      expect(again.status).toBe(409);
      expect(other.body).toMatchObject({ result: 'refused', reason: STARTING });
      const during = await answers.frame('c1');
      expect(during).toMatchObject({ kind: 'none', reason: STARTING });
      expect((await send(during, { picks: [], notes: 'ещё' })).body).toMatchObject({ result: 'refused', reason: STARTING });
      expect(launches).toHaveLength(1);
      world.time += 60_000;
      expect(await answers.frame('c1')).toMatchObject({ resumable: true });
    });

    it('после 25 с хук всё же отметил ответ, окно открылось — обычный кадр', async () => {
      const { answers, world, send } = closedResume({ self: false, answersAfter: 0 });
      await send(await answers.frame('c1'));
      world.progress.c1 = { humanAt: 600 };
      expect(await answers.frame('c1')).toMatchObject({ kind: 'none', reason: 'ответ отправлен' });
      // Окно встало: отметка запуска снята.
      world.rows.at(-1).open = true;
      expect(await answers.frame('c1')).toMatchObject({ resumable: true });
    });

    it.each([['жив', true], ['неизвестен', undefined]])('live к нажатию %s — refused, окно не запускается', async (_name, live) => {
      const { answers, world, launches, send } = closedResume();
      const frame = await answers.frame('c1');
      world.dump.c1.live = live;
      expect((await send(frame)).body).toMatchObject({ result: 'refused', reason: ALIVE });
      expect(launches).toEqual([]);
    });

    it('дамп к нажатию читается заново: процесс уже жив — refused', async () => {
      const { answers, world, launches, send } = closedResume();
      const frame = await answers.frame('c1');
      world.freshDump = { c1: { ...world.dump.c1, live: true } };
      expect((await send(frame)).body).toMatchObject({ result: 'refused', reason: ALIVE });
      expect(launches).toEqual([]);
    });

    it('список сессий к нажатию не прочитан — refused: окно могло уже открыться', async () => {
      const { answers, winMan, launches, send } = closedResume();
      const frame = await answers.frame('c1');
      winMan.claudeWtSessions.mockReturnValue({ ok: false, reason: 'boom' });
      expect((await send(frame)).body).toMatchObject({ result: 'refused', reason: 'состояние сессии не прочитано' });
      expect(launches).toEqual([]);
    });

    it.each([['resumable', 'h2'], ['closed', 'h1']])('%s: compactOk нет, compactFirst - 400', async (flag, entry) => {
      const { answers, launches, send } = closedResume();
      const frame = await answers.frame('c1', { entry });
      expect(frame[flag]).toBe(true);
      expect(frame).not.toHaveProperty('compactOk');
      expect((await send(frame, { entry, picks: [], notes: 'дальше', compactFirst: true })).status).toBe(400);
      expect(launches).toEqual([]);
    });

    it('команда с `/` на кадре без вопросов уходит сообщением, а не падает', async () => {
      const { answers, world, text, send } = closedResume();
      world.items = {};
      const res = await send(await answers.frame('c1'), { picks: [], notes: '/compact', allowCommands: true });
      expect(res.body).toMatchObject({ result: 'sent' });
      expect(text()).toBe('/compact');
    });

    it.each([
      ['открыли заново', (world) => {
        world.rows.push(row('c1', 'demo-c1', 30));
        world.windows[30] = { path: WEZ, processId: 44, title: 'demo-c1' };
        world.found['demo-c1'] = { sessionId: 'c1', title: 'demo-c1', state: 'active', questionText: '' };
      }],
      ['пришло новое сообщение', (world) => { world.items.c1.push(q('h3', 700)); }],
      ['на сообщение уже ответили', (world) => { world.progress.c1 = { humanAt: 450 }; }],
    ])('между кадром и Send %s — 409 stale, окно не запускается', async (_name, change) => {
      const { answers, world, launches, send } = closedResume();
      const frame = await answers.frame('c1');
      change(world);
      const res = await send(frame);
      expect(res.status).toBe(409);
      expect(res.body).toMatchObject({ error: 'stale', frame: expect.any(Object) });
      expect(launches).toEqual([]);
    });

    it('запуск не удался — refused, можно повторить', async () => {
      const { answers, send } = closedResume({ result: { ok: false, action: 'spawn', reason: 'ENOENT' } });
      const res = await send(await answers.frame('c1'));
      expect(res.body).toMatchObject({ result: 'refused', reason: 'сессия не запущена: ENOENT' });
      expect(res.body.frame).toMatchObject({ resumable: true });
    });

    it('состояние сессии не читается — refused без запуска: подтвердить будет нечем', async () => {
      const { answers, world, launches, send } = closedResume();
      const frame = await answers.frame('c1');
      delete world.progress.c1;
      expect((await send(frame)).body).toMatchObject({ result: 'refused', reason: 'состояние сессии не прочитано' });
      expect(launches).toEqual([]);
    });

    it('пока одна сессия поднимается, другие отвечаются', async () => {
      const { answers, world, send } = closedResume();
      const closedFrame = await answers.frame('c1');
      let open;
      world.gate = new Promise((r) => { open = r; });
      const pending = send(closedFrame);
      const { version } = await answers.frame('s1');
      expect((await answers.press({ id: 's1', version, picks })).body.result).toBe('sent');
      open();
      expect((await pending).body.result).toBe('sent');
    });
  });
});

describe('createSessionAnswers: snooze и пробуждение (Claude, Codex, agy)', () => {
  const NOW = 1000;
  const done = (id, over = {}) => ({ id, name: `demo-${id}`, at: 500, closedAt: 505, ...over });
  const marked = (id, at, text) => ({ id, at, kind: 'marked', text });

  it('waiting и frame().waiting скрывают отложенные живые, потомков отложенной head и отложенные закрытые', async () => {
    let snoozed = new Set(['s1', 'c1']);
    const list = [done('c1'), done('c2', { at: 600 })];
    const closed = {
      unread: (rows) => closedUnread(list, { rows, snoozed, nowSec: NOW }),
      find: (id) => list.find((i) => i.id === id) ?? null,
      isUnread: (id, rows) => closedUnread(list.filter((i) => i.id === id), { rows, nowSec: NOW }).length > 0,
    };
    const { answers, world } = setup({ closed, snoozedIds: () => snoozed });
    // s2 — потомок отложенной s1 (через heads), s3 — обычная ждущая agy-сессия.
    world.heads = { s2: 's1' };
    world.rows.push(row('s3', 'gamma', 30, { vendor: 'agy', lastActivity: 300, agentAsks: false, agentState: 'review' }));
    world.windows[30] = { path: WEZ, processId: 44, title: 'gamma' };
    world.found.gamma = {
      sessionId: 's3', title: 'gamma', vendor: 'agy', source: 'agy', turnId: 't1',
      state: 'review', summary: 'Готово', turnAt: 300,
    };
    world.items = { c1: [marked('h1', 500, 'Итог c1')], c2: [marked('h2', 600, 'Итог c2')] };

    expect(answers.waiting().map((w) => w.id)).toEqual(['s3', 'c2']);
    expect((await answers.frame()).waiting.map((w) => w.id)).toEqual(['s3', 'c2']);

    // Отложенная закрытая по прямому id всё ещё несёт closedUnread: true (разрешает переотложить/unsnooze).
    const snoozedClosedFrame = await answers.frame('c1');
    expect(snoozedClosedFrame).toMatchObject({ id: 'c1', closed: true, closedUnread: true });

    // После снятия snooze все возвращаются в очередь.
    snoozed = new Set();
    expect(answers.waiting().map((w) => w.id)).toEqual(['s2', 's1', 's3', 'c1', 'c2']);
  });

  it('отложенная закрытая head не гасит живых потомков в очереди', () => {
    const { answers, world } = setup({ snoozedIds: () => new Set(['gone']) });
    world.heads = { s2: 'gone' };
    world.closedIds = new Set(['gone']);
    expect(answers.waiting().map((w) => w.id)).toContain('s2');
  });

  it('то же в кадре Answer', async () => {
    const { answers, world } = setup({ snoozedIds: () => new Set(['gone']) });
    world.heads = { s2: 'gone' };
    world.closedIds = new Set(['gone']);
    expect((await answers.frame()).waiting.map((w) => w.id)).toContain('s2');
  });

  it('wokenUnreadAt возвращает проснувшуюся просмотренную живую сессию (в т.ч. Codex) в waiting и кадр', async () => {
    let woken = 0;
    const { answers, world } = setup({ wokenUnreadAt: (id) => (id === 'cx' ? woken : 0) });
    world.rows = [
      row('cx', 'codex-task', 30, {
        vendor: 'codex', agentState: 'review', agentSeen: true, agentAsks: false, focusedAt: 500, lastActivity: 400,
      }),
    ];
    world.windows = { 30: { path: WEZ, processId: 44, title: 'codex-task' } };
    world.found = {
      'codex-task': {
        sessionId: 'cx', title: 'codex-task', vendor: 'codex', source: 'codex-choices', turnId: 't1',
        state: 'review', summary: 'Готово в Codex', turnAt: 400,
      },
    };

    expect(answers.waiting()).toEqual([]);
    woken = 600;
    expect(answers.waiting()).toEqual([{ id: 'cx', name: 'codex-task' }]);
    const f = await answers.frame();
    expect(f).toMatchObject({ id: 'cx', kind: 'review', text: 'Готово в Codex', waiting: [{ id: 'cx', name: 'codex-task' }] });

    // После фокуса окна (focusedAt >= woken) пропадает из waiting.
    world.rows[0].focusedAt = 600;
    expect(answers.waiting()).toEqual([]);
  });

  it('кадр непрочитанной закрытой (включая Codex/agy и resumable) несёт closedUnread: true; прочитанной и History — нет', async () => {
    let seenMap = {};
    const list = [done('c-agy')];
    const closed = {
      unread: (rows) => closedUnread(list, { rows, seen: seenMap, nowSec: NOW }),
      find: (id) => list.find((i) => i.id === id) ?? null,
      isUnread: (id, rows) => closedUnread(list.filter((i) => i.id === id), { rows, seen: seenMap, nowSec: NOW }).length > 0,
    };
    const { answers, world } = setup({
      closed,
      makeResume: ({ winMan, world: w }) => {
        w.dump = {
          'c-agy': { cwd: '/p/demo', title: 'demo-agy', vendor: 'agy', live: false },
          'hist-codex': { cwd: '/p/demo', title: 'hist-codex', vendor: 'codex', live: false },
        };
        w.progress = { 'c-agy': { humanAt: 100 }, 'hist-codex': { humanAt: 100 } };
        winMan.claudeWtDumpSession = (id) => w.dump[id] ?? null;
        return createResumeAnswer({ winMan, readProgress: (_d, id) => w.progress[id] ?? null });
      },
    });
    world.rows = [];
    world.items = {
      'c-agy': [marked('h1', 500, 'Итог agy')],
      'hist-codex': [marked('h2', 500, 'Обычная история codex')],
    };

    const unreadFrame = await answers.frame('c-agy');
    expect(unreadFrame).toMatchObject({ id: 'c-agy', closed: true, closedUnread: true, resumable: true });

    // Прочитанная самозакрытая (q): closedUnread исчезает и меняется версия кадра.
    seenMap = { 'c-agy': 500 };
    const seenFrame = await answers.frame('c-agy');
    expect(seenFrame.closed).toBe(true);
    expect(seenFrame.closedUnread).toBeUndefined();
    expect(seenFrame.version).not.toBe(unreadFrame.version);

    // Обычная History (не в self-closed.json): closedUnread нет даже при resumable: true.
    const histFrame = await answers.frame('hist-codex');
    expect(histFrame).toMatchObject({ id: 'hist-codex', resumable: true });
    expect(histFrame.closedUnread).toBeUndefined();
  });
});
