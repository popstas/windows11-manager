import { describe, it, expect, vi } from 'vitest';

// Два окна с одним заголовком: чьё какое, знает только отметка службы.
const fixture = vi.hoisted(() => ({ marks: [] }));

vi.mock('../windows.js', () => ({
  getWindows: () => [10, 20].map(id => ({ id, getTitle: () => 'job', getBounds: () => ({ x: id, y: 0 }) })),
}));
vi.mock('../monitors.js', () => ({ getMons: () => [] }));
vi.mock('./index.js', () => ({ getClaudeWtConfig: () => ({}), isTerminalWindow: () => true }));
vi.mock('./sessions.js', () => ({
  loadSessionRowsFor: () => ({ codex: { title: 'job', cwd: '/c' }, agy: { title: 'job', cwd: '/p' } }),
}));
vi.mock('./taskbar-hide-store.js', () => ({ backgroundIds: () => new Set(), backgroundWindows: () => fixture.marks }));

const { openSessionMap } = await import('./view.js');

const index = { job: { id: 'agy', cwd: '/p' } };

describe('openSessionMap с одноимёнными окнами', () => {
  it('без отметок сессия у окна с большим HWND', () => {
    fixture.marks = [];
    expect([...openSessionMap(index, { slots: {} })]).toEqual([['agy', 20]]);
  });

  it('по отметкам у каждой сессии своё окно, и тёзка вне индекса называет заголовок и каталог', () => {
    fixture.marks = [{ hwnd: 10, key: 'codex', name: 'job' }, { hwnd: 20, key: 'agy', name: 'job' }];
    const opened = new Map();
    expect([...openSessionMap(index, { slots: {} }, null, opened)]).toEqual([['codex', 10], ['agy', 20]]);
    expect(opened.get('codex')).toEqual({ title: 'job', cwd: '/c' });
  });

  it('отмеченная сессия не достаётся второму окну по заголовку', () => {
    fixture.marks = [{ hwnd: 10, key: 'agy', name: 'job' }];
    expect([...openSessionMap(index, { slots: {} })]).toEqual([['agy', 10]]);
  });
});
