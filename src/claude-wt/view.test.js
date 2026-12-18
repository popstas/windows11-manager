import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const fixture = vi.hoisted(() => ({ dir: '', vendors: {}, contexts: {} }));

// Тяжёлые соседи view.js (аддон окон, мониторы) здесь не нужны — только
// сопоставление заголовка с сессией.
vi.mock('../windows.js', () => ({ getWindows: () => [] }));
vi.mock('../monitors.js', () => ({ getMons: () => [] }));
vi.mock('./index.js', () => ({
  getClaudeWtConfig: () => ({ enabled: true, statePath: 's', progressDir: fixture.dir }),
  isTerminalWindow: () => true,
}));
vi.mock('./state.js', () => ({
  readState: () => ({ slots: { a1: { focusedAt: 5, cwd: '/p/exp' }, w1: { titles: ['wt-slot'], cwd: '/p/exp.feat', lastSeen: 1 } } }),
}));
vi.mock('./sessions.js', () => ({
  loadSessionIndexAndOwnersFor: () => ({
    index: {
      'planfix_bot-tg-1': { id: 'a1', cwd: '/p/exp' },
      'wt-child': { id: 'w2', cwd: '/p/exp.feat' },
    },
    owners: { w1: '/p/exp', w2: '/p/exp' },
    vendors: fixture.vendors,
    contexts: fixture.contexts,
  }),
  loadShellSessionsFor: () => [],
}));

const { claudeWtWindowSessions, claudeWtWindowChoices } = await import('./view.js');

describe('Codex choices use indexed vendor and rollout telemetry', () => {
  beforeEach(() => {
    fixture.dir = fs.mkdtempSync(path.join(os.tmpdir(), 'view-codex-'));
    fixture.vendors = { w2: { vendor: 'codex', agent: { state: 'review', updated: 100, contextPct: 42 } } };
  });
  afterEach(() => {
    fs.rmSync(fixture.dir, { recursive: true, force: true });
    fixture.dir = '';
    fixture.vendors = {};
  });
  const write = (value) => fs.writeFileSync(path.join(fixture.dir, 'w2.state.json'), JSON.stringify(value));

  it('carries vendor, source and turnId to screen and file checks without losing context', () => {
    write({ source: 'codex-choices', turnId: 'turn-a', state: 'review', updated: 101.5, turnAt: 101.5, summary: 'Done' });
    expect(claudeWtWindowChoices({ id: 8, title: 'wt-child' }, { fresh: true })).toMatchObject({
      sessionId: 'w2', vendor: 'codex', source: 'codex-choices', turnId: 'turn-a', contextPct: 42, turnAt: 101.5, summary: 'Done',
    });
  });

  it('a newer active dump removes review and questions from the hook', () => {
    write({ source: 'codex-choices', turnId: 'old', state: 'review', updated: 100, freeQuestion: true });
    fixture.vendors.w2.agent = { state: 'active', updated: 102, contextPct: 43 };
    expect(claudeWtWindowChoices({ id: 8, title: 'wt-child' }, { fresh: true })).toMatchObject({
      vendor: 'codex', state: 'active', choices: null, freeQuestion: false, contextPct: 43,
    });
  });

  it('failed fresh hook read cannot enable input from a cached dump', () => {
    expect(claudeWtWindowChoices({ id: 8, title: 'wt-child' }, { fresh: true })).toBeNull();
  });

  it('a Codex source without its indexed vendor cannot use the Claude path', () => {
    write({ source: 'codex-choices', turnId: 'turn-a', state: 'review', updated: 101.5, turnAt: 101.5 });
    fixture.vendors = {};
    expect(claudeWtWindowChoices({ id: 8, title: 'wt-child' }, { fresh: true })).toBeNull();
  });

  it('agy передаёт vendor, source и turnId, а без vendor в индексе не откатывается на Claude', () => {
    fixture.vendors = { w2: { vendor: 'agy', agent: { state: 'review', updated: 100, contextPct: 18 } } };
    write({ source: 'agy', turnId: 'agy-1', state: 'review', updated: 102, turnAt: 101.5, summary: 'Готово', contextPct: 22 });
    expect(claudeWtWindowChoices({ id: 8, title: 'wt-child' }, { fresh: true })).toMatchObject({
      sessionId: 'w2', vendor: 'agy', source: 'agy', turnId: 'agy-1', contextPct: 22, turnAt: 101.5, summary: 'Готово',
    });
    fixture.vendors = {};
    expect(claudeWtWindowChoices({ id: 8, title: 'wt-child' }, { fresh: true })).toBeNull();
  });
});

describe('claudeWtWindowSessions — заголовок для значков проекта', () => {
  // По этому полю iconFor выбирает значок badges: сырой заголовок с глифом
  // или приставкой zellij сломал бы каждое правило с `^`, и planfix_bot-tg-…
  // молча получал бы значок telegram.
  it('отдаёт заголовок без глифа и приставки zellij — тот, по которому найдена сессия', () => {
    const got = claudeWtWindowSessions([{ id: 7, title: 'popstas | ✳ planfix_bot-tg-1' }]);
    expect(got).toEqual([{ id: 7, sessionId: 'a1', cwd: '/p/exp', projectCwd: '', focusedAt: 5, unreadAt: 0, title: 'planfix_bot-tg-1', task: false }]);
  });
});

describe('claudeWtWindowSessions — владелец сессии', () => {
  // По projectCwd iconFor берёт иконку и значки основного проекта у сессии
  // из worktree. Владелец ищется по id, а не по заголовку.
  it('сессия из дампа несёт projectCwd владельца', () => {
    expect(claudeWtWindowSessions([{ id: 8, title: 'wt-child' }])[0])
      .toMatchObject({ sessionId: 'w2', cwd: '/p/exp.feat', projectCwd: '/p/exp' });
  });

  it('и сессия, найденная по слоту, — тоже по id', () => {
    expect(claudeWtWindowSessions([{ id: 9, title: 'wt-slot' }])[0])
      .toMatchObject({ sessionId: 'w1', cwd: '/p/exp.feat', projectCwd: '/p/exp' });
  });
});

describe('контекст Claude у клавиш доски — из дампа', () => {
  beforeEach(() => {
    fixture.dir = fs.mkdtempSync(path.join(os.tmpdir(), 'view-context-'));
    fixture.contexts = { w2: { contextPct: 8, compactAt: 200 } };
    fs.writeFileSync(path.join(fixture.dir, 'w2.state.json'), JSON.stringify({ state: 'idle', updated: 100, contextPct: 25 }));
  });
  afterEach(() => {
    fs.rmSync(fixture.dir, { recursive: true, force: true });
    fixture.dir = '';
    fixture.contexts = {};
  });

  it('значение после сжатия перекрывает state.json', () => {
    expect(claudeWtWindowChoices({ id: 8, title: 'wt-child' }, { fresh: true })).toMatchObject({ contextPct: 8, state: 'idle' });
  });
});
