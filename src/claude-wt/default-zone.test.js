import { describe, it, expect, vi, afterEach } from 'vitest';

vi.mock('./index.js', () => ({ getClaudeWtConfig: vi.fn() }));
vi.mock('./head-zones.js', () => ({ resolveZone: vi.fn(), fancyMonitorAt: vi.fn() }));
vi.mock('../placement.js', () => ({ placeWindow: vi.fn() }));
vi.mock('../no-autoplace.js', () => ({ markNoAutoplace: vi.fn() }));

const { placeInDefaultZone } = await import('./default-zone.js');

const ZONES = [{ monitor: 1, position: 1 }, { monitor: 2, position: 3 }, { monitor: 3, position: 1 }];
const RECT = { x: 10, y: 20, width: 800, height: 600 };
const win = { id: 9 };
const cursor = { x: 100, y: 100 };

function deps(extra = {}) {
  return {
    config: vi.fn(() => ({ defaultZones: ZONES, defaultZonesProblems: [] })),
    monitorAt: vi.fn(() => 2),
    resolveZone: vi.fn(() => ({ rect: RECT })),
    place: vi.fn(async () => ({ changes: [], skipped: [] })),
    markNoAutoplace: vi.fn(),
    ...extra,
  };
}

const log = vi.spyOn(console, 'log').mockImplementation(() => {});
const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
afterEach(() => { log.mockClear(); warn.mockClear(); });

describe('placeInDefaultZone', () => {
  it('ставит в зону монитора под курсором', async () => {
    const d = deps();
    expect(await placeInDefaultZone(win, cursor, {}, d)).toBe(true);
    expect(d.monitorAt).toHaveBeenCalledWith(cursor);
    expect(d.resolveZone).toHaveBeenCalledWith({ monitor: 2, position: 3 });
    expect(d.place).toHaveBeenCalledWith({ w: win, rule: { pos: RECT }, isBulk: false });
    expect(d.markNoAutoplace).toHaveBeenCalledWith(9);
    expect(log).toHaveBeenCalledWith('[claude-wt] default zone 2:3');
  });

  it('монитор под курсором без зоны — false, окно не трогают', async () => {
    const d = deps({ monitorAt: vi.fn(() => 4) });
    expect(await placeInDefaultZone(win, cursor, {}, d)).toBe(false);
    expect(d.place).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
  });

  it('монитор под курсором не узнан — warn, а не тишина', async () => {
    const d = deps({ monitorAt: vi.fn(() => null) });
    expect(await placeInDefaultZone(win, cursor, {}, d)).toBe(false);
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(/^\[claude-wt\] default zone: .*100,100/));
  });

  it('без курсора — первая зона списка', async () => {
    const d = deps();
    expect(await placeInDefaultZone(win, null, {}, d)).toBe(true);
    expect(d.resolveZone).toHaveBeenCalledWith({ monitor: 1, position: 1 });
    expect(d.monitorAt).not.toHaveBeenCalled();
  });

  it('Ctrl (cursor.noAutoplace) — false', async () => {
    const d = deps();
    expect(await placeInDefaultZone(win, { ...cursor, noAutoplace: true }, {}, d)).toBe(false);
    expect(d.place).not.toHaveBeenCalled();
  });

  it('пустой defaultZones — false, зону не разрешают', async () => {
    const d = deps({ config: () => ({ defaultZones: [], defaultZonesProblems: [] }) });
    expect(await placeInDefaultZone(win, cursor, {}, d)).toBe(false);
    expect(d.resolveZone).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
  });

  it('причины разбора конфига — warn, даже когда годных зон нет', async () => {
    const d = deps({ config: () => ({ defaultZones: [], defaultZonesProblems: ['claudeWt.defaultZones: кривая'] }) });
    expect(await placeInDefaultZone(win, cursor, {}, d)).toBe(false);
    expect(warn).toHaveBeenCalledWith('[claude-wt] claudeWt.defaultZones: кривая');
  });

  it('конфиг не прочитался — false без исключения', async () => {
    const d = deps({ config: () => { throw new Error('no config'); } });
    expect(await placeInDefaultZone(win, cursor, {}, d)).toBe(false);
  });

  it.each([
    ['зона не разрешилась', { resolveZone: () => ({ error: 'monitor 2 is not connected' }) }],
    ['place вернул false', { place: async () => false }],
    ['place бросил', { place: async () => { throw new Error('dead window'); } }],
    ['монитор не прочитался', { monitorAt: () => { throw new Error('native'); } }],
  ])('%s — warn, false, пометки нет', async (_, over) => {
    const d = deps(over);
    expect(await placeInDefaultZone(win, cursor, {}, d)).toBe(false);
    expect(d.markNoAutoplace).not.toHaveBeenCalled();
    expect(warn.mock.calls[0][0]).toMatch(/^\[claude-wt\] default zone/);
  });

  it('raise: false — isBulk, без подъёма', async () => {
    const d = deps();
    await placeInDefaultZone(win, cursor, { raise: false }, d);
    expect(d.place).toHaveBeenCalledWith(expect.objectContaining({ isBulk: true }));
  });
});
