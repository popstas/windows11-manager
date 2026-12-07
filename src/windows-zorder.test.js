import { describe, it, expect, vi, beforeEach } from 'vitest';

// Аддон подменён объектом: настоящий собирается только на Windows.
const fakeAddon = vi.hoisted(() => ({ current: undefined }));
vi.mock('node-window-manager', () => ({
  windowManager: {},
  Window: class {},
  get addon() { return fakeAddon.current; },
}));

const load = () => import('./windows.js');

describe('placeWindowBelow', () => {
  beforeEach(() => {
    fakeAddon.current = undefined;
  });

  it('аддон без функции — отказ с причиной, не бросает', async () => {
    fakeAddon.current = { flashWindow() {} };
    const w = await load();
    expect(w.placeWindowBelow(1, 2)).toEqual({ ok: false, reason: 'аддон собран без placeWindowBelow' });
  });

  it('передаёт оба hwnd как есть; 1 — встало', async () => {
    const placeWindowBelow = vi.fn(() => 1);
    fakeAddon.current = { placeWindowBelow };
    const w = await load();
    expect(w.placeWindowBelow(0x10, 0x20)).toEqual({ ok: true });
    expect(placeWindowBelow).toHaveBeenCalledWith(0x10, 0x20);
  });

  it('-1 — head поверх всех, z-order пропущен', async () => {
    fakeAddon.current = { placeWindowBelow: () => -1 };
    const w = await load();
    const r = w.placeWindowBelow(0x10, 0x20);
    expect(r.ok).toBe(false);
    expect(r.reason).toMatch(/topmost/);
  });

  it('0 — вызов не прошёл', async () => {
    fakeAddon.current = { placeWindowBelow: () => 0 };
    const w = await load();
    expect(w.placeWindowBelow(0x10, 0x20).ok).toBe(false);
  });
});
