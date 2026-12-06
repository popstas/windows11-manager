import { describe, it, expect, vi } from 'vitest';

const arrangeGroup = vi.fn(async () => ({ ok: true, placed: 2 }));
vi.mock('./claude-wt/group-layout.js', () => ({ arrangeGroup: (...a) => arrangeGroup(...a) }));
const placeSessionInZone = vi.fn(async () => ({ ok: true, placed: 1, zone: '3:1' }));
vi.mock('./claude-wt/zone-place.js', () => ({ placeSessionInZone: (...a) => placeSessionInZone(...a) }));
vi.mock('./windows.js', () => ({ focusWindowById: vi.fn(), getActiveWindowId: vi.fn(), getWindowById: vi.fn() }));
vi.mock('./placement.js', () => ({ placeWindow: vi.fn() }));
vi.mock('./claude-wt/view.js', () => ({ claudeWtSessions: vi.fn() }));
vi.mock('./virtual-desktop.js', () => ({ virtualDesktop: {} }));
vi.mock('./monitors.js', () => ({ getMonitorByPoint: vi.fn(), getPrimaryMonitor: vi.fn() }));
vi.mock('./fancyzones.js', () => ({ fancyZonesToPos: vi.fn(), fancyZoneFrameBottom: vi.fn(() => 0) }));
vi.mock('./config.js', () => ({ getConfig: () => ({}) }));

const { arrangeClaudeWindows } = await import('./claude-layout.js');
const { claudeWtSessions } = await import('./claude-wt/view.js');
const { getPrimaryMonitor } = await import('./monitors.js');

describe('arrangeClaudeWindows', () => {
  it('список сессий запрашивается разово: полный не должен завести опрос сотен файлов', async () => {
    getPrimaryMonitor.mockReturnValue({ getWorkArea: () => ({ x: 0, y: 0, width: 800, height: 600 }) });
    claudeWtSessions.mockReturnValue({ ok: false, reason: 'хватит' });
    await arrangeClaudeWindows({ mode: 'tile', ids: [], log: vi.fn() });
    expect(claudeWtSessions).toHaveBeenCalledWith(expect.objectContaining({ brief: false, oneOff: true }));
  });

  // Группа идёт своей дорогой, мимо tileZones и рабочей области.
  it('mode group отдаёт группы и selected в arrangeGroup', async () => {
    const log = vi.fn();
    const res = await arrangeClaudeWindows({ mode: 'group', groups: [['h', 'c']], selected: 'c', log });
    expect(res).toEqual({ ok: true, placed: 2 });
    expect(arrangeGroup).toHaveBeenCalledWith({ groups: [['h', 'c']], selected: 'c', log });
  });

  it('mode zone уходит в placeSessionInZone с id и зоной', async () => {
    const log = vi.fn();
    const res = await arrangeClaudeWindows({ mode: 'zone', id: 's1', zone: { monitor: 3, position: 1 }, log });
    expect(res).toEqual({ ok: true, placed: 1, zone: '3:1' });
    expect(placeSessionInZone).toHaveBeenCalledWith({ id: 's1', zone: { monitor: 3, position: 1 }, log });
  });
});
