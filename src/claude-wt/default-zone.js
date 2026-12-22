/**
 * Новое окно сессии — в зону по умолчанию (`claudeWt.defaultZones`), а не на
 * место закрытой тёзки по слоту. Зовут только дороги нового окна (`project.js`):
 * дети head, явная зона и возврат сессии сюда не попадают.
 *
 * Зона — монитора под курсором пикера, без курсора — первая в списке. Отказ не
 * отменяет ничего: окно открывается и получает фокус, место — прежней дорогой.
 */
import { getClaudeWtConfig } from './index.js';
import { resolveZone, fancyMonitorAt } from './head-zones.js';
import { zoneKey } from './head-zones-helpers.js';
import { placeWindow } from '../placement.js';
import { markNoAutoplace } from '../no-autoplace.js';

const DEFAULT_DEPS = {
  config: () => getClaudeWtConfig(),
  monitorAt: point => fancyMonitorAt(point),
  resolveZone: zone => resolveZone(zone),
  // placeWindow(), а не placeWindowByConfig(): та прячет отказ (`false`).
  place: opts => placeWindow(opts),
  markNoAutoplace: id => markNoAutoplace(id),
};

/**
 * @param {{ id: number }} win
 * @param {{ x: number, y: number, noAutoplace?: boolean }|null} cursor
 * @returns {Promise<boolean>} окно стоит в зоне и закрыто от автоматики
 */
async function placeInDefaultZone(win, cursor, { raise = true } = {}, deps = {}) {
  const d = { ...DEFAULT_DEPS, ...deps };
  let cfg;
  try {
    cfg = d.config();
  } catch {
    return false;
  }
  for (const p of cfg.defaultZonesProblems ?? []) console.warn(`[claude-wt] ${p}`);
  const zones = cfg.defaultZones ?? [];
  // Ctrl в пикере — «поставь сюда и не двигай»: это уже просьба про место.
  if (!zones.length || cursor?.noAutoplace) return false;
  try {
    let zone = zones[0];
    if (cursor) {
      const monitor = d.monitorAt(cursor);
      if (monitor === null) console.warn(`[claude-wt] default zone: no FancyZones monitor at ${cursor.x},${cursor.y}`);
      zone = zones.find(z => z.monitor === monitor);
    }
    if (!zone) return false;
    const key = zoneKey(zone.monitor, zone.position);
    const { rect, error } = d.resolveZone(zone);
    if (error) {
      console.warn(`[claude-wt] default zone ${key}: ${error}`);
      return false;
    }
    if (!await d.place({ w: win, rule: { pos: rect }, isBulk: !raise })) {
      console.warn(`[claude-wt] default zone ${key}: window was not moved`);
      return false;
    }
    // Без пометки демон при первой привязке увёл бы окно в слот тёзки.
    d.markNoAutoplace(win.id);
    console.log(`[claude-wt] default zone ${key}`);
    return true;
  } catch (e) {
    console.warn(`[claude-wt] default zone: ${e.message}`);
    return false;
  }
}

export { placeInDefaultZone };
