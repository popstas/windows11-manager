import { describe, it, expect, vi } from 'vitest';

// openSessionMap читает свёрнутость по живому окну (getBounds), а не по слоту.
const wins = vi.hoisted(() => ({ list: [] }));
vi.mock('../windows.js', () => ({ getWindows: () => wins.list }));
vi.mock('../monitors.js', () => ({ getMons: () => [] }));
vi.mock('./index.js', () => ({ getClaudeWtConfig: () => ({}), isTerminalWindow: () => true }));
vi.mock('./tracker-helpers.js', () => ({
  resolveSession: (title) => (title.startsWith('?') ? null : { id: title.split(' ')[0] }),
}));

const { openSessionMap } = await import('./view.js');

const win = (id, title, bounds) => ({ id, getTitle: () => title, getBounds: () => bounds });
const NORMAL = { x: 100, y: 100, width: 800, height: 600 };
const PARKED = { x: -32000, y: -32000, width: 160, height: 28 };

describe('openSessionMap — свёрнутые окна', () => {
  it('складывает id сессий со свёрнутым окном, по порогу isMinimized', () => {
    wins.list = [
      win(1, 'a', NORMAL),
      win(2, 'b', PARKED),
      // Монитор слева от главного — не свёрнуто.
      win(3, 'c', { x: -1920, y: 0, width: 800, height: 600 }),
      win(4, '? чужое', PARKED),
    ];
    const minimized = new Set();
    const map = openSessionMap(new Map(), { slots: {} }, minimized);
    expect([...map.keys()].sort()).toEqual(['a', 'b', 'c']);
    expect([...minimized]).toEqual(['b']);
  });

  it('тёзки: решает окно-победитель (больший hwnd)', () => {
    wins.list = [win(5, 'a 1', PARKED), win(9, 'a 2', NORMAL)];
    const minimized = new Set();
    const map = openSessionMap(new Map(), { slots: {} }, minimized);
    expect(map.get('a')).toBe(9);
    expect(minimized.size).toBe(0);
  });

  it('getBounds упал — не свёрнуто, список цел', () => {
    wins.list = [{ id: 1, getTitle: () => 'a', getBounds: () => { throw new Error('gone'); } }];
    const minimized = new Set();
    expect(openSessionMap(new Map(), { slots: {} }, minimized).get('a')).toBe(1);
    expect(minimized.size).toBe(0);
  });

  it('без набора getBounds не зовётся', () => {
    const getBounds = vi.fn(() => PARKED);
    wins.list = [{ id: 1, getTitle: () => 'a', getBounds }];
    openSessionMap(new Map(), { slots: {} });
    expect(getBounds).not.toHaveBeenCalled();
  });
});
