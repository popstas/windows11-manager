// Прямоугольник зоны в физических пикселях (`GET /claude-wt/zone-rect`):
// настоящие resolveZone и fancyzones.js на временных файлах FancyZones,
// подменены только конфиг и мониторы.
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

let config;
let editor;
let live;
vi.mock('../config.js', () => ({ getConfig: () => config }));
vi.mock('../monitors.js', () => ({
  getSortedMonitors: () => editor,
  getFancyZoneMonitor: (n) => editor[n - 1],
  getWindowsMonitors: () => live,
  getMonitorByPoint: () => undefined,
}));

const { resolveZone } = await import('./head-zones.js');

// Два монитора, второй правее первого; координаты физические.
const monitor = (name, dpi, x) => ({
  monitor: name, dpi, 'left-coordinate': x, 'top-coordinate': 0, 'work-area-width': 2880, 'work-area-height': 1700,
});
const liveOf = (m) => ({
  bounds: { x: m['left-coordinate'], y: m['top-coordinate'], width: m['work-area-width'], height: m['work-area-height'] },
  getScaleFactor: () => m.dpi / 96,
});

let dir;
beforeAll(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zone-rect-'));
  fs.writeFileSync(path.join(dir, 'applied-layouts.json'), JSON.stringify({
    'applied-layouts': ['A', 'B'].map(name => ({
      device: { monitor: name }, 'applied-layout': { type: 'custom', uuid: 'u1' },
    })),
  }));
  fs.writeFileSync(path.join(dir, 'custom-layouts.json'), JSON.stringify({
    'custom-layouts': [{ uuid: 'u1', info: { zones: [
      { X: 0, Y: 0, width: 1001, height: 1700 },
      { X: 1001, Y: 0, width: 1879, height: 1700 },
    ] } }],
  }));
});
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

beforeEach(() => {
  config = { fancyZones: { path: dir } };
  editor = [monitor('A', 96, 0), monitor('B', 144, 2880)];
  live = editor.map(liveOf);
});

const physical = (zone) => resolveZone(zone, { physical: true });

describe('resolveZone({ physical: true })', () => {
  it('масштаб 100% — зона как в FancyZones', () => {
    expect(physical({ monitor: 1, position: 2 })).toEqual({ rect: { x: 1001, y: 0, width: 1879, height: 1700 } });
  });

  it('масштаб 150% — физические пиксели не делятся', () => {
    expect(physical({ monitor: 2, position: 2 })).toEqual({ rect: { x: 3881, y: 0, width: 1879, height: 1700 } });
    // Без physical та же зона — в пространстве окон, как и раньше.
    expect(resolveZone({ monitor: 2, position: 2 })).toEqual({ rect: { x: 2587, y: 0, width: 1253, height: 1133 } });
  });

  it('monitorsGaps учтён, monitorsOffset нет; числа целые', () => {
    config.monitorsGaps = { 2: { position: 'bottom', gap: 40.4 } };
    config.monitorsOffset = { 2: { left: -8, right: -8, top: 0, bottom: -8 } };
    expect(physical({ monitor: 2, position: 1 })).toEqual({ rect: { x: 2880, y: 0, width: 1001, height: 1660 } });
  });

  it('отключённый монитор, который помнит editor-parameters.json, — ошибка', () => {
    live = [live[0]];
    expect(physical({ monitor: 2, position: 1 }).error).toMatch(/monitor 2 is not connected/);
  });

  it('позиция вне раскладки — ошибка, отката через positionsMap нет', () => {
    config.positionsMap = [{ from: { monitor: 1, position: 3 }, to: { monitor: 1, position: 1 } }];
    expect(physical({ monitor: 1, position: 3 }).error).toMatch(/zones 1\.\.2/);
  });
});
