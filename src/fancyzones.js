import fs from 'node:fs';
import { getConfig } from './config.js';
import { getFancyZoneMonitor } from './monitors.js';
import { calcFancyZonePos, frameBottom } from './fancyzones-helpers.js';

/**
 * Монитор, раскладка и зона FancyZones по номерам.
 *
 * Зона не нашлась — правила размещения откатываются через `positionsMap`
 * (`{ positionsFallback: false }` это выключает). Откат нужен правилам: им
 * лучше похожая зона на живом мониторе, чем никакой. Зонам head и детей
 * (`claudeWt.headZones`) он вреден — зона отключённого монитора тихо
 * разрешилась бы на другом экране.
 */
function getFancyZoneInfo(opts, { positionsFallback = true, quiet = false } = {}) {
  let monitor, layout, zone;
  const config = getConfig();
  // quiet — для зовущих со своим журналом и дедупом причин (headZones):
  // своя строка здесь шла бы на каждый пересчёт, раз в минуту.
  const say = quiet ? () => {} : console.log;
  opts = { ...opts, monitor: Number(opts.monitor), position: Number(opts.position) };
  if (!opts.monitor) { say('fancyZones.monitor is required'); return false; }
  if (!opts.position) { say('fancyZones.position is required'); return false; }
  monitor = getFancyZoneMonitor(opts.monitor);
  const appliedLayouts = JSON.parse(fs.readFileSync(`${config.fancyZones.path}/applied-layouts.json`, 'utf8'))['applied-layouts'];
  const customLayouts = JSON.parse(fs.readFileSync(`${config.fancyZones.path}/custom-layouts.json`, 'utf8'))['custom-layouts'];
  if (monitor !== undefined) {
    const applied = appliedLayouts.find(lay => lay.device.monitor === monitor.monitor);
    if (!applied) { say(`layout not found: ${opts}`); return false; }
    if (applied['applied-layout'].type === 'custom') {
      layout = customLayouts.find(lay => lay.uuid === applied['applied-layout'].uuid);
    } else {
      say(`fancyZonesToPos(${opts}): only custom zone sets supported, don't use layout templates!`);
    }
    if (!layout) return false;
    zone = layout.info.zones[opts.position - 1];
  }
  if (!zone && positionsFallback) {
    const backup = config.positionsMap.find(p => p.from.monitor === opts.monitor && p.from.position === opts.position);
    if (backup) {
      const res = getFancyZoneInfo(backup.to);
      if (!res || !res.monitor || !res.layout || !res.zone) return false;
      monitor = res.monitor;
      layout = res.layout;
      zone = res.zone;
    }
  }
  return { monitor, layout, zone };
}

/**
 * Прямоугольник зоны в пространстве окон.
 *
 * `physical` — для того, кто DPI-aware и двигает своё окно сам (ccfzf-picker,
 * `GET /claude-wt/zone-rect`): физические пиксели без деления на масштаб и без
 * `monitorsOffset` (тот подгоняет невидимую рамку чужих окон), целые.
 * `monitorsGaps` действует и здесь.
 */
function fancyZonesToPos(opts, { positionsFallback = true, quiet = false, physical = false } = {}) {
  const { monitor, zone } = getFancyZoneInfo(opts, { positionsFallback, quiet });
  if (!zone) {
    if (!quiet) console.log(`Zone not found: ${JSON.stringify(opts)}`);
    return;
  }
  // left-coordinate/top-coordinate живут в том же пространстве, что и
  // Monitor.getBounds()/getWorkArea() node-window-manager (см. комментарий
  // ниже, у scaleFactor) — не пространстве Window.getBounds()/setBounds().
  // Совпадают ли они численно с node-window-manager bounds/work на
  // конкретной машине — не проверено и не гарантировано кодом; для
  // неосновного монитора это тем более не подтверждено (AGENTS.md,
  // «Possible trap on a non-primary monitor»). В зафиксированной фикстуре
  // data/FancyZonesProfile/editor-parameters.json (дамп PowerToys 0.95)
  // left-coordinate: -3840 у монитора, который в другом пространстве стоит на
  // -1920 — то есть числа между дампами разных версий/машин уже расходятся
  // вдвое, и полагаться на их «логичность» нельзя.
  const monBounds = {
    x: monitor['left-coordinate'],
    y: monitor['top-coordinate'],
    width: monitor['work-area-width'],
    height: monitor['work-area-height'],
  };
  const config = getConfig();
  // Геометрия монитора (editor-parameters.json FancyZones) — то же
  // пространство, что и Monitor.getBounds()/getWorkArea() node-window-manager
  // (vendor/node-window-manager/src/classes/monitor.ts: отдаются как есть,
  // без поправок). Окна двигаются в другом пространстве — getBounds()/
  // setBounds() node-window-manager делят/умножают на масштаб монитора внутри
  // самой обёртки (vendor/node-window-manager/src/classes/window.ts,
  // ~строки 22-56). scaleFactor переводит зону из первого пространства во
  // второе — calcFancyZonePos() делит на него координаты и размер зоны.
  const scaleFactor = monitor.dpi ? monitor.dpi / 96 : 1;
  const pos = calcFancyZonePos({
    zone,
    monBounds,
    monitorGaps: config?.monitorsGaps?.[opts.monitor],
    monitorsOffset: physical ? undefined : config?.monitorsOffset?.[opts.monitor],
    scaleFactor: physical ? 1 : scaleFactor,
  });
  if (physical) for (const k of ['x', 'y', 'width', 'height']) pos[k] = Math.round(pos[k]);
  return pos;
}

/** Невидимая нижняя рамка окна на мониторе FancyZones (нумерация кода), px окон. */
function fancyZoneFrameBottom(monitorNum) {
  const monitor = getFancyZoneMonitor(Number(monitorNum));
  return frameBottom({
    monitorsOffset: getConfig()?.monitorsOffset?.[monitorNum],
    scaleFactor: monitor?.dpi ? monitor.dpi / 96 : 1,
  });
}

function addFancyZoneHistory({ w, rule }) {
  const config = getConfig();
  if (!config.fancyZones?.enabled) return;
  const historyPath = `${config.fancyZones.path}/app-zone-history.json`;
  let history;
  try {
    history = JSON.parse(fs.readFileSync(historyPath, 'utf8'));
  } catch (e) {
    history = { 'app-zone-history': [] };
  }
  if (!Array.isArray(history['app-zone-history'])) {
    history['app-zone-history'] = [];
  }

  const list = history['app-zone-history'];
  const idx = list.findIndex(item => item['app-path']?.toLowerCase() === w.path.toLowerCase());
  if (idx !== -1) list.splice(idx, 1);

  const info = getFancyZoneInfo(rule.fancyZones);
  if (!info.monitor || !info.layout) {
    fs.writeFileSync(historyPath, JSON.stringify(history));
    return;
  }

  const device = {
    monitor: info.monitor.monitor,
    'monitor-instance': info.monitor['monitor-instance'],
    'serial-number': info.monitor['serial-number'],
    'monitor-number': info.monitor['monitor-number'],
    'virtual-desktop': info.monitor['virtual-desktop'],
  };

  const entry = {
    'app-path': w.path,
    history: [
      {
        'zone-index-set': [rule.fancyZones.position - 1],
        device,
        'zoneset-uuid': info.layout.uuid,
      },
    ],
  };

  list.push(entry);
  fs.writeFileSync(historyPath, JSON.stringify(history));
}

export { calcFancyZonePos, frameBottom } from './fancyzones-helpers.js';
export { getFancyZoneMonitor, getFancyZoneInfo, fancyZonesToPos, fancyZoneFrameBottom, addFancyZoneHistory };
