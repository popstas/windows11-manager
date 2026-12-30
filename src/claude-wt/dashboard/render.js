/**
 * HTML HTTP-дашборда агентов: дерево живых сессий, блоки залиты цветом статуса.
 * Чистая функция, без I/O. Спека: docs/superpowers/specs/2026-12-02-agents-dashboard-design.md,
 * вид — демо, одобренное Стасом (4a, 02.12).
 *
 * Страницу смотрят издалека и редко: цвет говорит всё, текст вторичен. JS на
 * странице минимален: masonry-раскладка (`MASONRY_JS`, без дыр под короткими
 * карточками) и Wake Lock (`WAKE_LOCK_JS`). Без JS `.grid` остаётся обычной
 * CSS-сеткой. Перечитывает страницу браузер сам (`meta refresh` раз в 10 с,
 * решение Стаса 02.12), так что упавший менеджер виден ошибкой браузера, а не
 * застывшей картинкой.
 *
 * Статус, цвета, пороги кольца и метки — с доски StreamDock (dock/render.js,
 * dock/slots.js): дашборд и кнопки обязаны говорить одним цветом.
 */
import { slotStatus } from '../ha/session-slots.js';
import { quietHidesButton } from '../taskbar-helpers.js';
import { basenameOfCwd } from '../project-helpers.js';
import { childrenActiveFor } from '../dock/slots.js';
import { cacheRed } from '../cache-red-helpers.js';
import {
  BG, BG_CHILDREN, BG_CACHE, RING_DISC, MARK_SIZE, markFor, markStroke, contextRing,
  shortTitle, esc, FONT, modelLetter, MODEL_OPACITY, round2,
} from '../dock/render.js';
import { DIM_OPACITY, STALE_HOURS, COMPACT_STALE_MINUTES, isDimmed } from './dimmed.js';
import { dimmedLast } from './tree.js';

const REFRESH_SEC = 10;
const GRID_GAP = 18;
const GRID_MIN_COL = 380;

// Кольцо по глубине: корень, ребёнок, внук и глубже.
const RING_SIZES = [76, 52, 42];

// Фон страницы и текст — не цвета статуса, их на доске нет.
const PAGE_BG = '#0f0f11';

const CSS = `
  * { box-sizing: border-box; }
  html, body { margin: 0; background: ${PAGE_BG}; color: #fff; font-family: ${FONT}; }
  .grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(${GRID_MIN_COL}px, 1fr)); gap: ${GRID_GAP}px; padding: ${GRID_GAP}px; align-items: start; }
  .grid.masonry { display: flex; gap: ${GRID_GAP}px; align-items: flex-start; }
  .grid.masonry > .col { flex: 1 1 0; min-width: 0; display: flex; flex-direction: column; gap: ${GRID_GAP}px; }
  .s { border-radius: 14px; padding: 14px 16px 16px; }
  .s .head { display: flex; align-items: flex-start; gap: 12px; }
  .s .txt { flex: 1; min-width: 0; }
  .s .proj { font-size: 15px; opacity: .75; }
  .s .title { font-size: 30px; font-weight: 600; line-height: 1.15; word-break: break-word; }
  .s svg { flex: none; }
  .kids { display: flex; flex-wrap: wrap; gap: 10px; margin-top: 14px; }
  .kids > .s { flex: 1 1 200px; padding: 10px 12px 12px; border: 2px solid rgba(0,0,0,.35); box-shadow: 0 2px 6px rgba(0,0,0,.35); }
  .kids > .s .title { font-size: 21px; }
  .kids > .s .proj { font-size: 13px; }
  .kids .kids > .s { flex: 1 1 150px; padding: 8px 10px 10px; }
  .kids .kids > .s .title { font-size: 17px; }
  .s.m { display: flex; flex-direction: column; }
  .s .model { align-self: flex-end; font-size: 13px; line-height: 1; margin-top: auto; padding-top: 4px; opacity: ${MODEL_OPACITY}; }
  .s.dimmed > .head, .s.dimmed > .model { opacity: ${DIM_OPACITY}; }
  .kids > .s.dimmed { border-color: rgba(0,0,0,${round2(0.35 * DIM_OPACITY)}); box-shadow: none; }
  .empty { padding: 18vh 18px 0; text-align: center; font-size: 48px; opacity: .6; }
  .error { font-size: 28px; word-break: break-word; }
  .foot { position: fixed; right: 14px; bottom: 8px; font-size: 13px; opacity: .45; }
`;


/**
 * Статус как на доске: тихий ход сессию непрочитанной не делает
 * (`quietHidesButton`), просмотренный вопрос серый (`slotStatus`, решение 1b).
 * Дочерняя сессия непрочитанной не бывает вовсе (решение Стаса 02.12): детей
 * читает их head, не Стас. Вопрос ребёнка виден меткой `?` в кольце.
 */
function statusOf(session, isChild) {
  const seen = isChild || quietHidesButton(session);
  return slotStatus(seen ? { ...session, agentSeen: true } : session);
}

function fillOf(session, isChild, cache) {
  const status = statusOf(session, isChild);
  if (cacheRed(session, status, cache.nowSec, cache.redMin, cache.autoExtendIds)) return { status: 'cache', fill: BG_CACHE };
  if (childrenActiveFor(session, status)) return { status: 'children', fill: BG_CHILDREN };
  return { status, fill: BG[status] ?? BG.idle };
}

/** `#rrggbb` -> [r, g, b]. */
const rgbOf = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));

/**
 * Погашенная карточка (решение Стаса 06.12: «всю карточку затенять и на 0.3»)
 * выглядит как вся карточка с `opacity: 0.3` над фоном страницы: фон — цвет
 * статуса, смешанный с фоном страницы, а шапка, буква, рамка и тень — на 0.3.
 *
 * Не `opacity` на самой карточке, проверено скриншотом:
 * - погашенный ребёнок яркого родителя просвечивал его цветом — серый idle
 *   выглядел зелёным, то есть врал о статусе;
 * - яркий ребёнок погашенного head гас бы вместе с ним, а вложенные
 *   погашенные перемножали бы прозрачность (0.3 × 0.3).
 * Поэтому смесь считается заранее и непрозрачна, а прозрачность получают
 * только свои шапка и буква (`.s.dimmed > .head`, `> .model`) — прямые
 * потомки, не шапки детей.
 */
function dimFill(fill) {
  const [a, b] = [rgbOf(fill), rgbOf(PAGE_BG)];
  if ([...a, ...b].some((n) => !Number.isFinite(n))) return fill;
  const mix = a.map((v, i) => Math.round(v * DIM_OPACITY + b[i] * (1 - DIM_OPACITY)));
  return `#${mix.map((n) => n.toString(16).padStart(2, '0')).join('')}`;
}

/**
 * Кольцо контекста с меткой. Геометрия из демо, правила — как у `ring` доски:
 * ноль — один тёмный круг, 100 и больше — целая окружность (дуга на 360°
 * вырождается в точку), мусор считается нулём. Дуга и цвет — `contextRing`
 * доски: цвет по токенам, дуга по доле до автокомпакта; `levels` — пороги из
 * `streamdock` (`contextThresholds`).
 */
function ring(session, size, mark, levels) {
  const { pct: p, fill } = contextRing({
    contextPct: session.agentContextPct,
    contextTokens: session.agentContextTokens,
    compactPct: session.agentCompactPct,
  }, levels);
  const c = size / 2;
  const r = round2(size * 0.36);
  const w = round2(size * 0.14);
  const stroke = `stroke="${fill}" stroke-width="${w}" fill="none"`;
  let arc = '';
  if (p >= 100) {
    arc = `<circle cx="${c}" cy="${c}" r="${r}" ${stroke}/>`;
  } else if (p > 0) {
    const angle = (p / 100) * 2 * Math.PI;
    const x = round2(c + r * Math.sin(angle));
    const y = round2(c - r * Math.cos(angle));
    arc = `<path d="M ${c} ${round2(c - r)} A ${r} ${r} 0 ${p > 50 ? 1 : 0} 1 ${x} ${y}" ${stroke}/>`;
  }
  const fontSize = round2(size * 0.4);
  // Обводка задана при кегле доски — здесь в той же доле кегля.
  const markWidth = mark?.stroke ? round2((mark.stroke * fontSize) / (mark.size ?? MARK_SIZE)) : 0;
  const label = mark
    ? `<circle cx="${c}" cy="${c}" r="${round2(r - w / 2 - 1)}" fill="${mark.color}"/>`
      + `<text x="${c}" y="${c}" dy=".35em" text-anchor="middle" font-weight="700" font-size="${fontSize}" fill="#fff"${markStroke(markWidth)}>${esc(mark.text)}</text>`
    : '';
  return `<svg width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">`
    + `<circle cx="${c}" cy="${c}" r="${round2(r + w / 2 + 1)}" fill="${RING_DISC}"/>${arc}${label}</svg>`;
}

/** Метка одна, порядок доски (`markFor`): вопрос > выкатка > фоновая команда. */
function markOf(session) {
  return markFor({
    asks: session.agentAsks === true,
    deploy: Array.isArray(session.agentDeploy) && session.agentDeploy.length > 0,
    shell: session.agentShell === true,
  });
}

/**
 * Тот же проект, что у родителя. Основной путь — `projectCwd` (см. `block`);
 * это запасной для сессий без него: basename совпадает или это его worktree
 * (`windows11-manager.agents-dashboard` под `windows11-manager`) — так живёт
 * большинство исполнителей. Нужна именно точка: `windows11-manager-old` — уже
 * другой проект. Пустой проект родителя не совпадает ни с чем.
 */
function sameProject(child, parent) {
  if (!parent) return false;
  return child === parent || child.startsWith(`${parent}.`);
}

function block({ session, children }, depth, parentProject, dim, levels, cache) {
  // Проект — владелец worktree, как у иконок окон (`iconFor`), иначе cwd.
  const project = basenameOfCwd(session.projectCwd || session.cwd);
  const { status, fill } = fillOf(session, depth > 0, cache);
  // Своё затемнение — только своё: ни от родителя, ни от детей (dimmed.js).
  const dimmed = dim(session);
  const proj = project && !sameProject(project, parentProject) ? `<div class="proj">${esc(project)}</div>` : '';
  const title = `<div class="title">${esc(shortTitle(session.title))}</div>`;
  // Буква модели (`modelLetter`, правило доски) — в правом нижнем углу, как
  // на доске (решение Стаса 05.12). Своей строкой под шапкой, прижатой к низу
  // (`.s.m`, `margin-top: auto`) и вправо (`align-self: flex-end`): блок в ряду
  // детей тянется по высоте соседа, а буква остаётся в углу. Строка своя,
  // поэтому ни на кольцо, ни на имя она не ляжет ни в узком, ни в растянутом
  // блоке; поверх (position: absolute) легла бы на длинное имя. Детей у такого
  // блока нет (`leaf`), так что `.kids` её не сдвинет.
  const letter = modelLetter(session);
  const model = letter ? `<div class="model">${esc(letter)}</div>` : '';
  const size = RING_SIZES[Math.min(depth, RING_SIZES.length - 1)];
  const kids = children.length
    ? `<div class="kids">${children.map((k) => block(k, depth + 1, project, dim, levels, cache)).join('')}</div>`
    : '';
  return `<div class="s ${status}${model ? ' m' : ''}${dimmed ? ' dimmed' : ''}" style="background:${dimmed ? dimFill(fill) : fill}">`
    + `<div class="head"><div class="txt">${proj}${title}</div>${ring(session, size, markOf(session), levels)}</div>`
    + `${kids}${model}</div>`;
}

// Masonry-раскладка без вертикальных дыр под короткими карточками (31.12):
// число колонок совпадает с fallback CSS grid, карточки из исходного порядка
// (`dimmedLast` внизу) кладутся в самую короткую колонку (при равенстве — левую).
const MASONRY_JS = '(function(){var g=document.querySelector(\'.grid\');if(!g)return;'
  + 'var items=[].slice.call(g.children),cur=0;'
  + 'function layout(){var cs=getComputedStyle(g),'
  + 'w=g.clientWidth-parseFloat(cs.paddingLeft)-parseFloat(cs.paddingRight),'
  + `n=Math.max(1,Math.floor((w+${GRID_GAP})/(${GRID_MIN_COL}+${GRID_GAP})));`
  + 'if(n===cur)return;cur=n;g.classList.add(\'masonry\');'
  + 'var cols=[],i;for(i=0;i<n;i++){var c=document.createElement(\'div\');c.className=\'col\';cols.push(c);}'
  + 'g.textContent=\'\';for(i=0;i<n;i++)g.appendChild(cols[i]);'
  + 'for(i=0;i<items.length;i++){var best=cols[0],h=best.offsetHeight,j;'
  + 'for(j=1;j<n;j++){if(cols[j].offsetHeight<h){best=cols[j];h=cols[j].offsetHeight;}}'
  + 'best.appendChild(items[i]);}}'
  + 'layout();window.addEventListener(\'resize\',layout);})();';

// Wake Lock (решение Стаса 02.12): не дать экрану смотрящей машины уснуть.
// Wake Lock есть только в безопасном контексте, а дашборд — на http://,
// поэтому на смотрящем Chrome нужен флаг
// chrome://flags/#unsafely-treat-insecure-origin-as-secure с адресом страницы.
// Без него в подвале остаётся «экран погаснет» — видно, что флаг не встал.
// Обновление от скрипта не зависит, его делает meta refresh; блокировка
// снимается при каждой перезагрузке и берётся заново.
const WAKE_LOCK_JS = "(function(){var w=document.getElementById('wl');"
  + "function lock(){if(!navigator.wakeLock)return;"
  + "navigator.wakeLock.request('screen').then(function(){w.textContent=' · экран держится';},function(){});}"
  + "lock();document.addEventListener('visibilitychange',function(){if(document.visibilityState==='visible')lock();});})();";

const pad2 = (n) => String(n).padStart(2, '0');
const clock = (d) => `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;

/**
 * `roots` — дерево из `buildTree`. `error` — сессии не прочитаны: страница всё
 * равно отдаётся и перечитывается, причина видна вместо дерева.
 * `contextLevels`, `contextTokenLevels` — пороги цвета колец (умолчания доски).
 * `cacheRedMin` — `claudeWt.cacheRedMin`, не задан — умолчание (`cacheRed`).
 * `autoExtendIds` — `Set` сессий с активным `autoExtend`, для них красный погашен.
 * `staleHours` и `compactStaleMinutes` — пороги затемнения
 * (`claudeWt.dashboard.*`); погашенные узлы уходят в конец своего уровня
 * (`dimmedLast`).
 */
function dashboardHtml(roots, {
  now = new Date(), host = '', error = '', staleHours = STALE_HOURS, compactStaleMinutes = COMPACT_STALE_MINUTES,
  contextLevels, contextTokenLevels, cacheRedMin, autoExtendIds,
} = {}) {
  const levels = { contextLevels, contextTokenLevels };
  const nowSec = now.getTime() / 1000;
  const cache = { nowSec, redMin: cacheRedMin, autoExtendIds };
  const dim = (session) => isDimmed(session, nowSec, staleHours, compactStaleMinutes);
  let body;
  if (error) body = `<div class="empty error">сессии не прочитаны: ${esc(error)}</div>`;
  else if (!roots?.length) body = '<div class="empty">нет живых сессий</div>';
  else body = `<div class="grid">${dimmedLast(roots, dim).map((n) => block(n, 0, null, dim, levels, cache)).join('')}</div>`;
  return [
    '<!DOCTYPE html>',
    '<html lang="ru">',
    '<head>',
    '<meta charset="utf-8">',
    `<meta http-equiv="refresh" content="${REFRESH_SEC}">`,
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    '<title>claude-wt — агенты</title>',
    `<style>${CSS}</style>`,
    '</head>',
    '<body>',
    body,
    `<div class="foot">${esc(host)} · обновлено ${clock(now)}<span id="wl"> · экран погаснет</span></div>`,
    `<script>${MASONRY_JS}${WAKE_LOCK_JS}</script>`,
    '</body>',
    '</html>',
  ].join('\n');
}

export { dashboardHtml };
