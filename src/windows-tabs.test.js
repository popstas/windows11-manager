import { describe, it, expect, vi, beforeEach } from 'vitest';

// Аддон подменён объектом: настоящий собирается только на Windows.
const fakeAddon = vi.hoisted(() => ({ current: undefined }));
vi.mock('node-window-manager', () => ({
  windowManager: {},
  Window: class {},
  get addon() { return fakeAddon.current; },
}));

const load = () => import('./windows.js');

describe('deleteTab / addTab', () => {
  beforeEach(() => {
    fakeAddon.current = undefined;
  });

  it('без аддона deleteTab/addTab отвечают false и не бросают', async () => {
    const w = await load();
    expect(w.hasTabControl(), 'без аддона управления нет').toBe(false);
    expect(w.deleteTab(1234)).toBe(false);
    expect(w.addTab(1234)).toBe(false);
  });

  it('аддон, собранный до этих функций, тоже даёт false', async () => {
    fakeAddon.current = { setTaskbarProgress() {}, flashWindow() {} };
    const w = await load();
    expect(w.hasTabControl()).toBe(false);
    expect(w.deleteTab(1234)).toBe(false);
  });

  it('с аддоном передают hwnd как есть и возвращают ответ аддона', async () => {
    const deleteTab = vi.fn(() => true);
    const addTab = vi.fn(() => false);
    fakeAddon.current = { deleteTab, addTab };
    const w = await load();
    expect(w.hasTabControl()).toBe(true);
    expect(w.deleteTab(0x1a2b)).toBe(true);
    expect(deleteTab, 'hwnd без преобразований').toHaveBeenCalledWith(0x1a2b);
    expect(w.addTab(0x1a2b)).toBe(false);
    expect(addTab).toHaveBeenCalledWith(0x1a2b);
  });

  it('видны через src/lib/index.js', async () => {
    const lib = await import('./lib/index.js');
    expect(typeof lib.deleteTab).toBe('function');
    expect(typeof lib.addTab).toBe('function');
    expect(typeof lib.hasTabControl).toBe('function');
  });
});

describe('getLastInputAt', () => {
  beforeEach(() => {
    fakeAddon.current = undefined;
  });

  it('секунды Unix: now минус простой, округление вниз', async () => {
    fakeAddon.current = { getUserIdleMs: () => 10_500 };
    const w = await load();
    expect(w.getLastInputAt(1_797_113_000_000)).toBe(1_797_112_989);
  });

  it('без аддона - null', async () => {
    const w = await load();
    expect(w.getLastInputAt(1_797_113_000_000)).toBeNull();
  });

  it('аддон без функции (собран раньше) - null', async () => {
    fakeAddon.current = { getActiveWindow() {} };
    const w = await load();
    expect(w.getLastInputAt(1_797_113_000_000)).toBeNull();
  });

  it('-1 (GetLastInputInfo отказал) - null', async () => {
    fakeAddon.current = { getUserIdleMs: () => -1 };
    const w = await load();
    expect(w.getLastInputAt(1_797_113_000_000)).toBeNull();
  });

  it('исключение аддона - null, не падает', async () => {
    fakeAddon.current = { getUserIdleMs: () => { throw new Error('boom'); } };
    const w = await load();
    expect(w.getLastInputAt(1_797_113_000_000)).toBeNull();
  });
});
