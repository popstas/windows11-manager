/**
 * Окна head и его детей по основным зонам FancyZones: чистая часть.
 *
 * Конфиг, геометрия «в какой зоне стоит окно», планы размещения ребёнка и
 * раскладки группы. Ни node-window-manager, ни файлов здесь нет — тесты
 * гоняются на машине разработчика. Спека:
 * docs/superpowers/specs/2026-11-11-claude-wt-head-zones-design.md.
 *
 * Номер монитора — номер FancyZones в нумерации кода (`getSortedMonitors`,
 * тот же, что у `tileZones` и `rule.fancyZones`), а не сырой порядок
 * `editor-parameters.json`: на popstas-nb они расходятся.
 */

/** @typedef {{x:number, y:number, width:number, height:number}} Rect */
/** @typedef {{monitor:number, position:number, rect:Rect, overlap?:number}} ZoneRect — overlap: невидимая нижняя рамка окна (`stackInCell`) */
/** @typedef {{monitors: {monitor:number, rect:Rect}[], zones: ZoneRect[]}} HeadLayout */
/** @typedef {{monitor:number|null, zone:number|null, slot:1|2|3|null}} Location */

import { isMinimized } from '../windows-helpers.js';
import { stackInCell } from '../claude-layout-helpers.js';
import { stripTitleDecoration } from './title-helpers.js';

/** Режимы `claudeWt.childPlacement`; первый — умолчание. */
const CHILD_PLACEMENTS = ['stack', 'free', 'deck'];

/** Доля площади окна внутри зоны, с которой окно считается стоящим в ней. */
const ZONE_MIN_SHARE = 0.6;

/** Мест в зоне по высоте: с четвёртого окна новое ложится поверх. */
const MAX_SLOTS = 3;

/** Окно нигде: свёрнуто, раскладки нет или вне всех мониторов. */
const NO_LOCATION = Object.freeze({ monitor: null, zone: null, slot: null });

const isPositiveInt = v => Number.isInteger(v) && v >= 1;

/**
 * Имя coord-сессии: `co-<суть>` — соглашение скилла head-session, по нему coord
 * открывают. Константа в коде, а не правило из конфига: `^co-` в
 * `claudeWt.windowIcons.badges` — косметика значка, и завязать на него
 * размещение значило бы менять поведение окон правкой иконок.
 */
const COORD_NAME = /^co-/;

/** Сессия — coord по имени (заголовок окна снимается до имени). */
function isCoordName(name) {
  return COORD_NAME.test(stripTitleDecoration(name));
}

/** Ключ зоны в картах и сообщениях: `1:4`. */
function zoneKey(monitor, position) {
  return `${monitor}:${position}`;
}

/**
 * `claudeWt.headZones`: монитор → пара основных зон.
 *
 * Разбор поэлементный, как у соседних списков конфига: одна опечатка не гасит
 * остальные мониторы, а её причина уходит в `problems` — молча выброшенная
 * запись выглядела бы как «зоны не работают» без единого следа в журнале.
 * Строки вместо чисел не принимаются: `'1'` в YAML — это уже кавычки, которые
 * человек поставил руками, и угадывать за него незачем.
 */
function normalizeHeadZones(raw) {
  const zones = {};
  const problems = [];
  if (raw === undefined || raw === null) return { zones, problems };
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    problems.push('claudeWt.headZones: ожидается карта «монитор: [зона, зона]»');
    return { zones, problems };
  }
  for (const [key, value] of Object.entries(raw)) {
    const monitor = Number(key);
    if (!isPositiveInt(monitor)) {
      problems.push(`claudeWt.headZones.${key}: номер монитора — целое от 1`);
      continue;
    }
    if (!Array.isArray(value) || value.length !== 2 || !value.every(isPositiveInt)) {
      problems.push(`claudeWt.headZones.${key}: ожидается пара номеров зон, например [3, 4]`);
      continue;
    }
    if (value[0] === value[1]) {
      problems.push(`claudeWt.headZones.${key}: зоны пары совпадают`);
      continue;
    }
    zones[monitor] = [value[0], value[1]];
  }
  return { zones, problems };
}

/**
 * `claudeWt.defaultZones`: по одной зоне на монитор, туда встаёт новое окно
 * сессии. Разбор поэлементный, как у `headZones`; форма пары — как у `tileZones`.
 */
function normalizeDefaultZones(raw) {
  const zones = [];
  const problems = [];
  if (raw === undefined || raw === null) return { zones, problems };
  if (!Array.isArray(raw)) {
    problems.push('claudeWt.defaultZones: ожидается список «{ monitor, position }»');
    return { zones, problems };
  }
  raw.forEach((item, i) => {
    const { monitor, position } = item ?? {};
    if (!isPositiveInt(monitor) || !isPositiveInt(position)) {
      problems.push(`claudeWt.defaultZones[${i}]: ожидается { monitor, position }, целые от 1`);
    } else if (zones.some(z => z.monitor === monitor)) {
      problems.push(`claudeWt.defaultZones[${i}]: у монитора ${monitor} зона уже есть — запись пропущена`);
    } else {
      zones.push({ monitor, position });
    }
  });
  return { zones, problems };
}

/** Как ставить ребёнка без явной зоны. Всё незнакомое — `stack`, умолчание. */
function normalizeChildPlacement(raw) {
  const v = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  return CHILD_PLACEMENTS.includes(v) ? v : CHILD_PLACEMENTS[0];
}

const isRect = r => r && [r.x, r.y, r.width, r.height].every(Number.isFinite) && r.width > 0 && r.height > 0;

function overlapArea(a, b) {
  const w = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const h = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  return w > 0 && h > 0 ? w * h : 0;
}

/**
 * Прямоугольник монитора из `editor-parameters.json` в пространстве окон.
 *
 * Формула та же, что у зон (`calcFancyZonePos`): editor-parameters живёт в
 * физических пикселях, окна — в логических, и между ними деление на dpi/96.
 * Разойдись они, окно в зоне числилось бы на соседнем мониторе.
 */
function editorMonitorRect(entry) {
  const scale = entry?.dpi ? entry.dpi / 96 : 1;
  const raw = {
    x: entry?.['left-coordinate'],
    y: entry?.['top-coordinate'],
    width: entry?.['work-area-width'],
    height: entry?.['work-area-height'],
  };
  if (scale === 1) return raw;
  return {
    x: Math.round(raw.x / scale),
    y: Math.round(raw.y / scale),
    width: Math.round(raw.width / scale),
    height: Math.round(raw.height / scale),
  };
}

/**
 * Основная зона, в которой стоит окно: не меньше 60% площади окна внутри неё.
 *
 * Зоны одного монитора законно перекрываются (на правом мониторе ноутбука —
 * на 364 px), и окно в полосе перекрытия подходит обеим: побеждает большее
 * пересечение, а при равенстве — первая по списку, то есть первая в паре.
 */
function zoneOfRect(rect, zones) {
  if (!isRect(rect)) return null;
  const area = rect.width * rect.height;
  let best = null;
  let bestArea = 0;
  for (const zone of zones ?? []) {
    const inter = overlapArea(rect, zone.rect);
    if (inter / area >= ZONE_MIN_SHARE && inter > bestArea) {
      best = zone;
      bestArea = inter;
    }
  }
  return best;
}

/**
 * Место окна в зоне, 1–3, по верхней кромке и в целых числах.
 *
 * Пороги стоят посередине между верхними кромками, которые даёт
 * `stackInCell` на 1, 2 и 3 места: окно на всю зону — место 1, половины — 1
 * и 2, трети — 1, 2, 3. Округление `dy / (h/3)` отдало бы нижней половине
 * (ровно 1.5) место 3, а счёт по центру окна — окну на всю зону место 2.
 */
function slotInZone(rect, zone) {
  const p = Math.floor(zone.height / MAX_SLOTS);
  const dy = rect.y - zone.y;
  if (2 * dy < p) return 1;
  if (4 * dy < 7 * p) return 2;
  return 3;
}

/** Монитор FancyZones, на котором центр окна, или null. */
function monitorOfRect(rect, monitors) {
  if (!isRect(rect)) return null;
  const cx = rect.x + rect.width / 2;
  const cy = rect.y + rect.height / 2;
  const hit = (monitors ?? []).find(({ rect: m }) => (
    isRect(m) && cx >= m.x && cx < m.x + m.width && cy >= m.y && cy < m.y + m.height
  ));
  return hit ? hit.monitor : null;
}

/**
 * Где стоит окно: монитор, основная зона и место в ней.
 *
 * Свёрнутое окно нигде не стоит и места не занимает — то же правило, что у
 * плитки и у трекера (`isMinimized` из windows-helpers, по прямоугольнику).
 */
function locateWindow(bounds, layout) {
  if (!layout || !isRect(bounds) || isMinimized(bounds)) return NO_LOCATION;
  const zone = zoneOfRect(bounds, layout.zones);
  return {
    monitor: zone ? zone.monitor : monitorOfRect(bounds, layout.monitors),
    zone: zone ? zone.position : null,
    slot: zone ? slotInZone(bounds, zone.rect) : null,
  };
}

/**
 * Какие основные зоны окно занимает для режима `free`.
 *
 * Окно, стоящее в зоне (правило 60%), занимает только её — иначе заложенное в
 * раскладку перекрытие (3:1 и 3:4 на правом мониторе ноутбука) делало бы
 * соседку занятой. Окно ни в одной зоне (развёрнутое, растянутое руками на
 * пол-экрана) занимает каждую зону, которую закрывает хотя бы на треть её
 * площади: по одному правилу 60% развёрнутый head не занимал бы ничего, и
 * ребёнок вставал бы поверх половины head при свободном соседнем мониторе.
 */
function zonesCovered(rect, loc, zones) {
  if (!isRect(rect)) return [];
  if (loc?.zone != null) return (zones ?? []).filter(z => z.monitor === loc.monitor && z.position === loc.zone);
  return (zones ?? []).filter(z => overlapArea(rect, z.rect) * 3 >= z.rect.width * z.rect.height);
}

/**
 * Стопка детей одного head в зоне: где встанет новый и кто из своих сдвинется.
 *
 * `own` — видимые дети этого head, уже стоящие в зоне. Пока их меньше трёх,
 * зона делится на `k + 1` равных мест, свои переставляются на места 1..k в
 * порядке их нынешнего положения сверху вниз (перестановка при открытии —
 * решение Стаса, на закрытие окна она не распространяется), новый — на
 * место `k + 1`. С трёх и больше сетка остаётся из трёх мест, новый ложится
 * поверх места `(k mod 3) + 1`, а остальные не двигаются: высота окна никогда
 * не меньше трети зоны.
 *
 * `overlap` — невидимая нижняя рамка окна, см. `stackInCell`.
 *
 * @param {{ zone: Rect, own: {id: string, rect: Rect}[], overlap?: number }} opts
 * @returns {{ moves: {id: string, pos: Rect}[], pos: Rect }}
 */
function stackPlan({ zone, own, overlap = 0 }) {
  const k = own.length;
  if (k >= MAX_SLOTS) return { moves: [], pos: stackInCell(zone, MAX_SLOTS, overlap)[k % MAX_SLOTS] };
  const places = stackInCell(zone, k + 1, overlap);
  const ordered = [...own].sort((a, b) => a.rect.y - b.rect.y);
  return {
    moves: ordered.map((c, i) => ({ id: c.id, pos: places[i] })),
    pos: places[k],
  };
}

/**
 * Место поверх чужих окон: сетка из трёх, место `(count mod 3) + 1`, никто
 * не двигается. Так режим `free` делит зону чужой группы, когда других
 * вариантов нет.
 */
function overlayPos(zone, count, overlap = 0) {
  return stackInCell(zone, MAX_SLOTS, overlap)[count % MAX_SLOTS];
}

/**
 * Зона ребёнка в режиме `stack`: соседняя основная зона монитора head, а если
 * head не в основной зоне (развёрнут, перетащен руками) — вторая зона пары.
 * Монитор head не в headZones или неизвестен — null, и окно ставится как
 * раньше.
 */
function pickStackZone({ headLoc, headZones }) {
  const pair = headLoc?.monitor != null ? headZones?.[headLoc.monitor] : null;
  if (!pair) return null;
  const position = headLoc.zone === pair[1] ? pair[0] : pair[1];
  return { monitor: headLoc.monitor, position };
}

/**
 * Зона coord при открытии (Стас 07.12, как в раскладке группы): основная зона,
 * где стоит head, — целиком, под head; head вне основных зон (развёрнут,
 * перетащен руками) — первая зона пары его монитора. Монитор head не в
 * headZones или неизвестен — null, и ребёнок ставится по общему правилу.
 */
function pickCoordZone({ headLoc, headZones }) {
  const pair = headLoc?.monitor != null ? headZones?.[headLoc.monitor] : null;
  if (!pair) return null;
  const position = headLoc.zone != null ? headLoc.zone : pair[0];
  return { monitor: headLoc.monitor, position };
}

/**
 * Порядок перебора зон режима `free`: сначала пара монитора head, потом
 * остальные мониторы по возрастанию номера, внутри пары — её порядок. Только
 * зоны, у которых сейчас есть прямоугольник (`available`).
 */
function freeCandidates({ headZones, headMonitor, available }) {
  const byKey = new Map((available ?? []).map(z => [zoneKey(z.monitor, z.position), z]));
  const monitors = Object.keys(headZones ?? {}).map(Number).sort((a, b) => a - b);
  const order = monitors.includes(headMonitor)
    ? [headMonitor, ...monitors.filter(m => m !== headMonitor)]
    : monitors;
  const out = [];
  for (const m of order) {
    for (const p of headZones[m]) {
      const z = byKey.get(zoneKey(m, p));
      if (z) out.push(z);
    }
  }
  return out;
}

/**
 * Зона режима `free`.
 *
 * `occupancy` по ключу зоны: `own` — видимые дети этого head, `foreign` —
 * все остальные окна сессий со стола head, включая самого head. Порядок
 * предпочтений:
 * 1. пустая зона — первая по кандидатам;
 * 2. зона только своих детей — где их меньше, при равенстве первая; дальше
 *    правило стопки;
 * 3. везде чужие — где окон меньше всего; новое окно ложится поверх
 *    (`overlay`), чужие не двигаются.
 */
function pickFreeZone({ candidates, occupancy }) {
  const occ = z => occupancy.get(zoneKey(z.monitor, z.position)) ?? { own: 0, foreign: 0 };
  const empty = candidates.find(z => occ(z).own + occ(z).foreign === 0);
  if (empty) return { zone: empty, how: 'stack' };
  const minBy = (list, f) => list.reduce((best, z) => (best === null || f(z) < f(best) ? z : best), null);
  const ownOnly = minBy(candidates.filter(z => occ(z).foreign === 0), z => occ(z).own);
  if (ownOnly) return { zone: ownOnly, how: 'stack' };
  const least = minBy(candidates, z => occ(z).own + occ(z).foreign);
  return least ? { zone: least, how: 'overlay' } : null;
}

/**
 * Группа для раскладки — группа корня дерева head (решение Стаса 06.12.2026:
 * tile с любой сессии дерева раскладывает всё дерево корня).
 *
 * Исходная группа — первая по порядку `groups`, где есть `selected`, иначе
 * первая, где есть сессия активного окна (`activeId`). «Первая» — именно
 * первая: пикер кладёт группы от самого глубокого head, и лучшую здесь не
 * выбирают. Затем подъём к корню: пока в `groups` есть другая группа, где head
 * найденной стоит ребёнком (не первым), берётся она — первая такая по порядку.
 * Head, которого нет ничьим ребёнком, — корень: его группа и возвращается.
 * Циклы в `groups` режутся множеством посещённых групп.
 */
function pickGroup({ groups, selected, activeId }) {
  const list = groups ?? [];
  const find = id => (id ? list.find(g => g.includes(id)) ?? null : null);
  let group = find(selected) ?? find(activeId);
  const seen = new Set();
  while (group && !seen.has(group)) {
    seen.add(group);
    const head = group[0];
    const parent = list.find(g => g !== group && g.indexOf(head) > 0);
    if (!parent || seen.has(parent)) break;
    group = parent;
  }
  return group;
}

/**
 * Кто в раскладке группы где стоит (часть 4, Стас 27.11).
 *
 * coord — прямой ребёнок head, у которого в `groups` есть своя группа (его id
 * первым), или чьё имя — coord (`isCoord`, Стас 07.12: coord без детей тоже
 * coord): он встаёт в первую зону под head. Стопка второй зоны — прямые дети
 * head, не coord, затем дети coord (внуки head). Глубина один уровень: группы
 * внуков не разворачиваются, правнуки в раскладку не попадают.
 *
 * @param {{ group: string[], groups: string[][], isCoord?: (id: string) => boolean }} opts
 * @returns {{ head: string, coords: string[], stack: string[] }}
 */
function groupMembers({ group, groups, isCoord = () => false }) {
  const [head, ...kids] = group;
  const own = new Map();
  for (const g of groups ?? []) {
    if (g?.length && g[0] !== head && !own.has(g[0])) own.set(g[0], g.slice(1));
  }
  const coordOf = id => own.has(id) || Boolean(isCoord(id));
  const coords = kids.filter(coordOf);
  const stack = kids.filter(id => !coordOf(id));
  const seen = new Set([head, ...kids]);
  for (const c of coords) {
    for (const id of own.get(c) ?? []) {
      if (seen.has(id)) continue;
      seen.add(id);
      stack.push(id);
    }
  }
  return { head, coords, stack };
}

/**
 * Раскладка группы: head в первую зону пары, дети стопкой во вторую — мест
 * `min(n, 3)`, ребёнок `i` на место `(i mod 3) + 1`, с четвёртого поверх.
 * В режиме `deck` — все дети во второй зоне целиком.
 */
function groupPlan({ first, second, n, mode = 'stack', overlap = 0 }) {
  if (!n) return { head: first, children: [] };
  // deck: все дети во второй зоне целиком, друг на друге.
  if (mode === 'deck') return { head: first, children: Array.from({ length: n }, () => second) };
  const places = stackInCell(second, Math.min(n, MAX_SLOTS), overlap);
  return { head: first, children: Array.from({ length: n }, (_, i) => places[i % MAX_SLOTS]) };
}

export {
  CHILD_PLACEMENTS,
  ZONE_MIN_SHARE,
  MAX_SLOTS,
  NO_LOCATION,
  zoneKey,
  normalizeDefaultZones,
  normalizeHeadZones,
  normalizeChildPlacement,
  editorMonitorRect,
  zoneOfRect,
  slotInZone,
  monitorOfRect,
  locateWindow,
  stackPlan,
  overlayPos,
  pickStackZone,
  pickCoordZone,
  isCoordName,
  COORD_NAME,
  freeCandidates,
  pickFreeZone,
  pickGroup,
  groupMembers,
  groupPlan,
  zonesCovered,
};
