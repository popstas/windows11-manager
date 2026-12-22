import { describe, it, expect, vi, beforeEach } from 'vitest';

// Постановка — подставная: проверяется только, с подъёмом окна её зовут или без.
vi.mock('../placement.js', () => ({ placeWindowByConfig: vi.fn(async () => ({ changes: [], skipped: [] })) }));
vi.mock('../no-autoplace.js', () => ({ markNoAutoplace: vi.fn() }));

const { placeWindowByConfig } = await import('../placement.js');
const { placeSpawnedWindow } = await import('./project.js');

const win = { id: 9, getBounds: () => ({ x: 0, y: 0, width: 800, height: 600 }) };
const monitorAt = () => ({ bounds: { x: 0, y: 0, width: 1920, height: 1080 } });
const cursor = { x: 100, y: 100 };

describe('placeSpawnedWindow: подъём окна', () => {
  beforeEach(() => placeWindowByConfig.mockClear());

  it('по умолчанию — обычная постановка, с подъёмом', async () => {
    await placeSpawnedWindow(win, 'task-a', () => 0, cursor, { monitorAt });
    expect(placeWindowByConfig).toHaveBeenCalledTimes(1);
    expect(placeWindowByConfig.mock.calls[0]).toHaveLength(1);
  });

  // Откат ребёнка head: placeWindow() без isBulk делает bringToTop(), а это
  // тот же вызов, которым отдают фокус.
  it('raise: false — постановка isBulk, без bringToTop', async () => {
    await placeSpawnedWindow(win, 'task-a', () => 0, cursor, { monitorAt, raise: false });
    expect(placeWindowByConfig).toHaveBeenCalledWith(expect.objectContaining({ window: 9 }), { isBulk: true });
  });
});

describe('placeSpawnedWindow: зона по умолчанию', () => {
  beforeEach(() => placeWindowByConfig.mockClear());

  it('зона главнее курсора и слота; стол не назначен', async () => {
    const placeDefault = vi.fn(async () => true);
    const res = await placeSpawnedWindow(win, 'task-a', () => 0, cursor, { monitorAt, raise: false, defaultZone: true, placeDefault });
    expect(res).toBeNull();
    expect(placeDefault).toHaveBeenCalledWith(win, cursor, { raise: false });
    expect(placeWindowByConfig).not.toHaveBeenCalled();
  });

  it('зона не применилась — прежняя дорога', async () => {
    const placeDefault = vi.fn(async () => false);
    await placeSpawnedWindow(win, 'task-a', () => 0, cursor, { monitorAt, defaultZone: true, placeDefault });
    expect(placeWindowByConfig).toHaveBeenCalledTimes(1);
  });

  it('без defaultZone зону не спрашивают', async () => {
    const placeDefault = vi.fn(async () => true);
    await placeSpawnedWindow(win, 'task-a', () => 0, cursor, { monitorAt, placeDefault });
    expect(placeDefault).not.toHaveBeenCalled();
    expect(placeWindowByConfig).toHaveBeenCalledTimes(1);
  });
});
