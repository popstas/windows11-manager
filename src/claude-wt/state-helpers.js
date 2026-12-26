/** Pure helper functions for claude-wt state. No external I/O. */

const STATE_VERSION = 1;
const MAX_TITLES = 10;
// Отметки без слота: старше — мусор давно закрытых сессий.
const MARKS_KEEP_SEC = 7 * 24 * 3600;
// Место окна закрытой сессии: не видели дольше — забывается (`pruneSlots`).
const SLOT_KEEP_SEC = 7 * 24 * 3600;

function emptyState() {
  return { version: STATE_VERSION, slots: {}, marks: {}, lastLayout: [], updated: 0 };
}

/** Newest first, no duplicates, bounded — a session renamed all day must not grow the file. */
function rememberTitle(titles, title) {
  const list = Array.isArray(titles) ? titles : [];
  if (!title) return list;
  return [title, ...list.filter(t => t !== title)].slice(0, MAX_TITLES);
}

function isBounds(b) {
  return Boolean(b) && ['x', 'y', 'width', 'height'].every(k => Number.isFinite(b[k]));
}

/** Update only the fields that were passed; everything else is carried over. */
function upsertSlot(slot, { title, cwd, bounds, desktop, focusedAt, unreadAt, now } = {}) {
  const base = slot ?? { titles: [], cwd: '', bounds: null, desktop: null, focusedAt: 0, unreadAt: 0, lastSeen: 0 };
  return {
    titles: title ? rememberTitle(base.titles, title) : base.titles,
    cwd: cwd ?? base.cwd,
    bounds: bounds ?? base.bounds,
    desktop: desktop ?? base.desktop,
    // Когда окно сессии последний раз выходило на передний план. Единственный
    // сигнал «человек это увидел», который вообще есть: Windows по нему же
    // гасит подсветку кнопки на таскбаре.
    focusedAt: focusedAt ?? base.focusedAt ?? 0,
    // Когда сессию явно вернули в непросмотренное («Mark unread» пикера,
    // `claude-wt session unread` агента), epoch-секунды, как `focusedAt`.
    // Едет в файл трекера: у читателя своя отметка взгляда (seen.json
    // пикера), и откат одного `focusedAt` её не перебивает — а `unreadAt`
    // новее обеих перебивает. Снимается новым фокусом сам (focusedAt >
    // unreadAt) и явным «просмотрено» (ноль).
    unreadAt: unreadAt ?? base.unreadAt ?? 0,
    lastSeen: now ?? base.lastSeen,
  };
}

function normalizeState(raw, nowMs = Date.now()) {
  if (!raw || typeof raw !== 'object' || raw.version !== STATE_VERSION) return emptyState();
  const slots = {};
  for (const [id, slot] of Object.entries(raw.slots ?? {})) {
    if (!slot || !Array.isArray(slot.titles) || !slot.titles.length) continue;
    if (!isBounds(slot.bounds)) continue;
    slots[id] = {
      titles: slot.titles.filter(t => typeof t === 'string' && t).slice(0, MAX_TITLES),
      cwd: typeof slot.cwd === 'string' ? slot.cwd : '',
      bounds: slot.bounds,
      desktop: Number.isFinite(slot.desktop) ? slot.desktop : null,
      // Файлы, записанные до появления поля, просто не знают о фокусе — это
      // «не смотрели», ровно то, что означает ноль.
      focusedAt: Number.isFinite(slot.focusedAt) ? slot.focusedAt : 0,
      unreadAt: Number.isFinite(slot.unreadAt) ? slot.unreadAt : 0,
      lastSeen: Number.isFinite(slot.lastSeen) ? slot.lastSeen : 0,
    };
  }
  // `{focusedAt, unreadAt}` открытых окон без слота (`applyPendingUnread`).
  // Чистка только по возрасту: при старте демона окна ещё не привязаны, и
  // чистка по открытым окнам стёрла бы живые отметки.
  const marks = {};
  for (const [id, mark] of Object.entries(raw.marks ?? {})) {
    const { focusedAt, unreadAt } = mark ?? {};
    if (!Number.isFinite(focusedAt) || !Number.isFinite(unreadAt)) continue;
    if (Math.max(focusedAt, unreadAt) < nowMs / 1000 - MARKS_KEEP_SEC) continue;
    marks[id] = { focusedAt, unreadAt };
  }
  const lastLayout = (Array.isArray(raw.lastLayout) ? raw.lastLayout : [])
    .filter(id => typeof id === 'string' && slots[id]);
  return {
    version: STATE_VERSION,
    slots,
    marks,
    lastLayout,
    updated: Number.isFinite(raw.updated) ? raw.updated : 0,
  };
}

/**
 * Состояние без мест окон давно закрытых сессий; убирать нечего — тот же объект.
 *
 * Возраст считается от самого свежего `lastSeen` в файле, а не от часов: после
 * недели выключенного ноутбука раскладка не должна пропасть. Часы — только
 * потолок для этой точки: одна отметка из будущего унесла бы всё остальное.
 *
 * Не трогает: слоты из `lastLayout`; слоты открытых окон — по заголовку
 * (`openTitles`, из истории слота или из дампа), потому что у свёрнутого окна
 * `lastSeen` стоит на месте; слоты без `lastSeen` — возраст неизвестен.
 */
function pruneSlots(state, { openTitles = [], sessionIndex = {}, nowSec = Date.now() / 1000 } = {}) {
  const entries = Object.entries(state.slots);
  const newest = entries.reduce((max, [, slot]) => Math.max(max, slot.lastSeen), 0);
  const cutoff = Math.min(newest, nowSec) - SLOT_KEEP_SEC;
  const open = new Set(openTitles);
  const kept = new Set([...state.lastLayout, ...openTitles.map(title => sessionIndex?.[title]?.id)]);
  const slots = Object.fromEntries(entries.filter(([id, slot]) => !slot.lastSeen || slot.lastSeen >= cutoff
    || kept.has(id) || slot.titles.some(title => open.has(title))));
  return Object.keys(slots).length === entries.length ? state : { ...state, slots };
}

export { STATE_VERSION, emptyState, rememberTitle, upsertSlot, normalizeState, isBounds, pruneSlots };
