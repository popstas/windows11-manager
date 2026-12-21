import { describe, it, expect, vi, beforeEach } from 'vitest';

// claudeWtWindowAgents: что из state.json и слота доезжает до кнопок панели
// задач и списка тихих звонка. Соседи view.js — заглушки.
vi.mock('../windows.js', () => ({ getWindows: () => [] }));
vi.mock('../monitors.js', () => ({ getMons: () => [] }));
vi.mock('./index.js', () => ({
  getClaudeWtConfig: () => ({
    enabled: true, statePath: 's', progressDir: 'p',
    projects: [{ name: 'home', cwd: '/home', commands: [{ label: 'log', text: '/worklog' }] }],
    dockCommands: [
      { label: 'brs', text: '/brainstorming' },
      { label: 's2t', text: '/sess2task', when: 'done' },
      { label: 'compact', text: '/compact', when: 'done' },
    ],
  }),
  isTerminalWindow: () => true,
}));
vi.mock('./state.js', () => ({
  readState: () => ({
    slots: {
      q1: { focusedAt: 50 },
      // «Непросмотрено» от claude-session-unread: focusedAt откатан, unreadAt новее.
      u1: { focusedAt: 10, unreadAt: 60 },
      // Отметку перекрыл фокус окна после неё.
      f1: { focusedAt: 70, unreadAt: 60 },
      // Итог нетихого хода (loudAt 45) не смотрели: фокус был в 30.
      l1: { focusedAt: 30 },
      // Смотрели после него.
      l2: { focusedAt: 45 },
    },
  }),
}));
vi.mock('./sessions.js', () => ({
  loadSessionIndexAndOwnersFor: () => ({
    index: {
      // Сессия worktree проекта home: владелец — /home, по нему и команды доски.
      'quiet-head': { id: 'q1', cwd: '/home-wt' }, 'unread-head': { id: 'u1', cwd: '/plain' }, 'seen-head': { id: 'f1' },
      'loud-head': { id: 'l1' }, 'loud-seen': { id: 'l2' },
    },
    owners: { q1: '/home' },
    // У сессии loud-seen есть задача вольта (`task` дампа ccfzf).
    tasks: { l2: true },
  }),
  loadShellSessionsFor: () => new Set(),
}));
const readOne = vi.hoisted(() => vi.fn());
vi.mock('./progress.js', () => ({
  createProgressReader: () => ({ read: readOne }),
  loadProgress: () => ({
    q1: { state: 'review', updated: 40, quiet: true },
    u1: { state: 'idle', updated: 40, quiet: true },
    f1: { state: 'idle', updated: 40, quiet: false, apiError: true },
    l1: { state: 'review', updated: 50, quiet: true, loudAt: 45 },
    l2: { state: 'review', updated: 50, quiet: true, loudAt: 45, question: 'Мержить?' },
  }),
}));

vi.mock('./dock-skills.js', async (importOriginal) => ({
  ...(await importOriginal()),
  loadDockSkills: () => ({
    '/home': { start: [{ label: 'new-task', text: '/new-task' }], done: [{ label: 'close', text: '/close-task' }] },
  }),
}));

const { claudeWtWindowAgents, claudeWtWindowChoices } = await import('./view.js');

describe('claudeWtWindowAgents — тихий ход', () => {
  it('agentQuiet из state.json, agentUnread — unreadAt слота новее фокуса', () => {
    const got = claudeWtWindowAgents([
      { id: 1, title: '✳ quiet-head' }, { id: 2, title: 'unread-head' }, { id: 3, title: 'seen-head' },
    ]);
    expect(got.map(a => [a.sessionId, a.agentQuiet, a.agentUnread])).toEqual([
      ['q1', true, false],
      ['u1', true, true],
      ['f1', false, false],
    ]);
  });

  it('agentApiError — apiError из state.json, без него false', () => {
    const got = claudeWtWindowAgents([{ id: 1, title: 'seen-head' }, { id: 2, title: 'unread-head' }]);
    expect(got.map(a => [a.sessionId, a.agentApiError])).toEqual([['f1', true], ['u1', false]]);
  });

  it('agentQuestionOpen — открытый вопрос из state.json при любом состоянии', () => {
    const got = claudeWtWindowAgents([{ id: 1, title: 'loud-seen' }, { id: 2, title: 'loud-head' }]);
    expect(got.map(a => [a.sessionId, a.agentQuestionOpen])).toEqual([['l2', true], ['l1', false]]);
  });

  it('agentLoudUnseen — loudAt хука новее фокуса окна; без loudAt — false', () => {
    const got = claudeWtWindowAgents([
      { id: 1, title: 'loud-head' }, { id: 2, title: 'loud-seen' }, { id: 3, title: 'quiet-head' },
    ]);
    expect(got.map(a => [a.sessionId, a.agentLoudUnseen])).toEqual([['l1', true], ['l2', false], ['q1', false]]);
  });
});

describe('claudeWtWindowChoices', () => {
  const choices = { id: 'c1', questions: [{ n: 1, options: ['a', 'b'] }], marks: ['придуманнаястрокаответа'] };
  const labels = (found) => found.commands.map((c) => c.label).join(' ');
  beforeEach(() => readOne.mockReset());

  it('сессия окна, её заголовок без приставок, состояние, вопросы и поля ряда', () => {
    readOne.mockReturnValue({ state: 'review', updated: 40, choices });
    expect(claudeWtWindowChoices({ id: 1, title: 'work | ✳ quiet-head' })).toEqual({
      sessionId: 'q1', title: 'quiet-head', state: 'review', choices, cwd: '/home-wt', projectCwd: '/home',
      question: false, questionText: '', freeQuestion: false, apiError: false, fresh: false, contextPct: 0, task: false,
      codeBlock: null, afterSddCompact: false, turnAt: 0, summary: '',
      commands: [
        { label: 'log', text: '/worklog' }, { label: 'close', text: '/close-task', learned: true },
        { label: 'brs', text: '/brainstorming' }, { label: 's2t', text: '/sess2task' },
      ],
    });
    expect(readOne).toHaveBeenCalledWith('p', 'q1', { fresh: false });
  });

  it('turnAt и summary из state.json — для кадра review', () => {
    readOne.mockReturnValue({ state: 'review', updated: 40, choices: null, turnAt: 30, summary: 'Сводка ответа' });
    expect(claudeWtWindowChoices({ id: 1, title: 'quiet-head' })).toMatchObject({ turnAt: 30, summary: 'Сводка ответа' });
  });

  it('последний блок кода — если не обрезан; compact → по codeBlocksCommand, не по prompt', () => {
    readOne.mockReturnValue({
      state: 'review', updated: 40, choices: null, prompt: '/sdd-compact',
      codeBlocks: [{ lang: 'sh', text: 'a', truncated: false }, { lang: 'md', text: 'b', truncated: false }],
      codeBlocksCommand: '',
    });
    expect(claudeWtWindowChoices({ id: 1, title: 'quiet-head' })).toMatchObject({
      codeBlock: { lang: 'md', text: 'b' }, afterSddCompact: false,
    });
    readOne.mockReturnValue({
      state: 'review', updated: 40, choices: null, codeBlocks: [{ lang: 'md', text: 'b', truncated: false }],
      codeBlocksCommand: '/sdd-compact',
    });
    expect(claudeWtWindowChoices({ id: 1, title: 'quiet-head' }).afterSddCompact).toBe(true);
    readOne.mockReturnValue({
      state: 'review', updated: 40, choices: null,
      codeBlocks: [{ lang: 'md', text: 'a', truncated: false }, { lang: 'md', text: 'b', truncated: true }],
    });
    expect(claudeWtWindowChoices({ id: 1, title: 'quiet-head' }).codeBlock).toBeNull();
  });

  it('head, ход начат ребёнком (тихий), idle с объявленным wait, команда "" — блок доходит, compact → нет', async () => {
    const { normalizeProgress } = await import('./progress-helpers.js');
    for (const state of ['review', 'idle']) {
      readOne.mockReturnValue(normalizeProgress({
        state, updated: 40, turnFrom: 'child', quiet: true, loudAt: 30, fresh: true,
        wait: { kind: 'external', ask: 'ок coord' },
        codeBlocks: [{ lang: 'md', text: 'итог для Стаса' }], codeBlocksCommand: '',
      }));
      expect(claudeWtWindowChoices({ id: 1, title: 'quiet-head' }), state).toMatchObject({
        state, codeBlock: { lang: 'md', text: 'итог для Стаса' }, afterSddCompact: false,
      });
    }
  });

  it('fresh в опциях доходит до чтения файла', () => {
    readOne.mockReturnValue({ state: 'idle', updated: 40, choices: null });
    claudeWtWindowChoices({ id: 1, title: 'quiet-head' }, { fresh: true });
    expect(readOne).toHaveBeenCalledWith('p', 'q1', { fresh: true });
  });

  it('questionText — текст вопроса AskUserQuestion для пикера', () => {
    readOne.mockReturnValue({ state: 'active', updated: 40, choices: null, question: 'Что выбрать?' });
    expect(claudeWtWindowChoices({ id: 1, title: 'quiet-head' })).toMatchObject({
      question: true, questionText: 'Что выбрать?',
    });
  });

  it('поля хука доходят до доски; question — только признак', () => {
    readOne.mockReturnValue({
      state: 'active', updated: 40, choices: null, question: 'Какой цвет?', freeQuestion: true, apiError: true, contextPct: 30,
    });
    expect(claudeWtWindowChoices({ id: 1, title: 'quiet-head' })).toMatchObject({
      question: true, freeQuestion: true, apiError: true, contextPct: 30,
    });
  });

  it('чистая сессия — фаза start: выученные start, без команд when: done', () => {
    readOne.mockReturnValue({ state: 'idle', updated: 40, choices: null, fresh: true, contextPct: 50 });
    const found = claudeWtWindowChoices({ id: 1, title: 'quiet-head' });
    expect(found.fresh).toBe(true);
    expect(labels(found)).toBe('log new-task brs');
  });

  it('чистая сессия с вопросами — фаза done: экран скиллов при ответах показывает ряд «сделано»', () => {
    readOne.mockReturnValue({ state: 'review', updated: 40, choices: { id: 'c1', questions: [] }, fresh: true, contextPct: 15 });
    expect(labels(claudeWtWindowChoices({ id: 1, title: 'quiet-head' }))).toBe('log close brs s2t compact');
  });

  it('чистая сессия на первом ходе (active) — фаза done: экран скиллов во время хода показывает ряд «сделано»', () => {
    readOne.mockReturnValue({ state: 'active', updated: 40, choices: null, fresh: true, contextPct: 15 });
    expect(labels(claudeWtWindowChoices({ id: 1, title: 'quiet-head' }))).toBe('log close brs s2t compact');
  });

  it('фаза done: выученные done, /compact с контекста 15%', () => {
    readOne.mockReturnValue({ state: 'review', updated: 40, choices: null, contextPct: 15 });
    expect(labels(claudeWtWindowChoices({ id: 1, title: 'quiet-head' }))).toBe('log close brs s2t compact');
  });

  it('задача в дампе прячет /sess2task', () => {
    readOne.mockReturnValue({ state: 'review', updated: 50, choices: null });
    const found = claudeWtWindowChoices({ id: 1, title: 'loud-seen' });
    expect(found.task).toBe(true);
    expect(labels(found)).toBe('brs');
  });

  it('без владельца команды — по cwd сессии: чужой каталог получает только общие', () => {
    readOne.mockReturnValue({ state: 'idle', updated: 40, choices: null });
    expect(claudeWtWindowChoices({ id: 1, title: 'unread-head' })).toMatchObject({
      cwd: '/plain', projectCwd: '', commands: [{ label: 'brs', text: '/brainstorming' }, { label: 's2t', text: '/sess2task' }],
    });
  });

  it('нет сессии — null без чтения; нет записи — null', () => {
    expect(claudeWtWindowChoices({ id: 1, title: 'чужое окно' })).toBe(null);
    expect(claudeWtWindowChoices(null)).toBe(null);
    expect(readOne).not.toHaveBeenCalled();
    readOne.mockReturnValue(null);
    expect(claudeWtWindowChoices({ id: 1, title: 'quiet-head' })).toBe(null);
  });
});
