import { describe, it, expect, vi } from 'vitest';

// Окна codex: claudeWtWindowSessions несёт `vendor` только у строки codex,
// claudeWtWindowAgents берёт состояние codex из дампа. Соседи view.js — заглушки.
vi.mock('../windows.js', () => ({ getWindows: () => [] }));
vi.mock('../monitors.js', () => ({ getMons: () => [] }));
vi.mock('./index.js', () => ({
  getClaudeWtConfig: () => ({ enabled: true, statePath: 's', progressDir: 'p' }),
  isTerminalWindow: () => true,
}));
vi.mock('./state.js', () => ({ readState: () => ({ slots: { c1: { focusedAt: 5 }, x1: { focusedAt: 5 } } }) }));
vi.mock('./sessions.js', () => ({
  loadSessionIndexAndOwnersFor: () => ({
    index: { 'claude-a': { id: 'c1', cwd: '/p' }, 'bus-smoke-codex': { id: 'x1', cwd: '/p' } },
    owners: {},
    vendors: { x1: { vendor: 'codex', agent: { state: 'review', summary: 'Готово', turnAt: 90, contextPct: 7, updated: 100 } } },
  }),
  loadShellSessionsFor: () => new Set(),
}));
vi.mock('./progress.js', () => ({
  createProgressReader: () => ({ read: () => null }),
  loadProgress: () => ({ c1: { state: 'active', updated: 100 } }),
}));

const { claudeWtWindowSessions, claudeWtWindowAgents } = await import('./view.js');

describe('окна codex в view.js', () => {
  const windows = [{ id: 1, title: '✳ claude-a' }, { id: 2, title: 'bus-smoke-codex' }];

  it('vendor есть только у окна codex, у Claude ключа нет', () => {
    const [claude, codex] = claudeWtWindowSessions(windows);
    expect('vendor' in claude).toBe(false);
    expect(claude).toEqual({ id: 1, sessionId: 'c1', cwd: '/p', projectCwd: '', task: false, focusedAt: 5, unreadAt: 0, title: 'claude-a' });
    expect(codex).toMatchObject({ id: 2, sessionId: 'x1', vendor: 'codex', title: 'bus-smoke-codex' });
  });

  it('состояние окна codex — из дампа, у Claude — из state.json', () => {
    const got = claudeWtWindowAgents(windows);
    expect(got.map(a => [a.sessionId, a.agentState, a.agentUpdated, a.agentSeen])).toEqual([
      ['c1', 'active', 100, false],
      ['x1', 'review', 100, false],
    ]);
  });
});
