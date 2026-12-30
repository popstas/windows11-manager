/**
 * Красная карточка доски и дашборда: кеш промпта сессии скоро остынет
 * (решение Стаса 17.12). Чистые функции, без I/O.
 *
 * Метка `cacheAt` приходит из дампа ccfzf (`indexCacheAts`), окно и признак
 * нового хода — те же, что у мигания кнопки панели задач (`cacheWarnDue`).
 * Порог — `claudeWt.cacheRedMin` (минуты), с `cacheWarnMinutes` пикера не
 * связан.
 */
import { cacheWarnDue, newTurnToRemember } from './taskbar-helpers.js';

/** Умолчание `claudeWt.cacheRedMin`: за сколько минут до остывания краснеть. */
const CACHE_RED_MIN = 15;

// Кеш живёт час: с 60 и больше каждая ждущая сессия была бы красной всегда.
const MAX_CACHE_RED_MIN = 59;

/** Число или непустая строка в 0…`max`, иначе `fallback`. */
function boundedNumber(value, max, fallback) {
  const isText = typeof value === 'string' && value.trim();
  const n = typeof value === 'number' || isText ? Number(value) : NaN;
  return n >= 0 && n <= max ? n : fallback;
}

/**
 * Порог из конфига: 0…59 минут, 0 выключает красный. Всё прочее — умолчание.
 * Пустой ключ YAML (`null`) и пустая строка — тоже: `Number` сделал бы из них 0.
 */
function cacheRedMinOf(value) {
  return boundedNumber(value, MAX_CACHE_RED_MIN, CACHE_RED_MIN);
}

/** Статусы карточки, которые не краснеют: работает, закрыта, слот пуст. */
const NOT_RED = new Set(['active', 'closed', 'empty']);

/**
 * Поля `cacheAt` и `cacheOwn` строки списка сессий. Обе — самой сессии, не
 * фонового агента: кеш у каждого свой, а окно и строка — родительские.
 *
 * `spent` (id → cacheAt) помнит увиденный новый ход. Дамп отстаёт от хода на
 * минуты, а idle-уведомление через минуту после хода переводит запись в `idle`,
 * и по ней одной новый ход уже не виден. Память живёт столько же, сколько
 * процесс.
 * Что помнить насовсем, решает `newTurnToRemember` — тот же, что у мигания
 * кнопки: `active` у самой метки её не отживает.
 */
function ownCache(id, cacheAt, record, spent) {
  if (!cacheAt) return {};
  const cacheOwn = { agentState: record?.state ?? null, agentUpdated: record?.updated ?? 0 };
  if (newTurnToRemember(cacheAt, cacheOwn)) spent.set(id, cacheAt);
  return spent.get(id) === cacheAt ? {} : { cacheAt, cacheOwn };
}

/**
 * Красить ли карточку. `status` — статус карточки (`slotStatus`), `nowSec` —
 * на каждой сборке свой: флаг меняется от одного хода времени. `redMin` —
 * порог из конфига, тоже свой на каждой сборке. Сессии из `autoExtendIds`
 * (ручной или родитель-ребёнок прогрев) не краснеют.
 */
function cacheRed(session, status, nowSec, redMin, autoExtendIds) {
  if (autoExtendIds?.has(session?.id)) return false;
  return !NOT_RED.has(status)
    && cacheWarnDue(session, cacheRedMinOf(redMin) * 60, nowSec, session?.cacheOwn);
}

export { CACHE_RED_MIN, MAX_CACHE_RED_MIN, boundedNumber, cacheRedMinOf, ownCache, cacheRed };
