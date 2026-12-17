/**
 * Красная карточка доски и дашборда: кеш промпта сессии скоро остынет
 * (решение Стаса 17.12). Чистые функции, без I/O.
 *
 * Метка `cacheAt` приходит из дампа ccfzf (`indexCacheAts`), окно и признак
 * нового хода — те же, что у мигания кнопки панели задач (`cacheWarnDue`).
 * С `cacheWarnMinutes` пикера порог не связан.
 */
import { cacheWarnDue, NEW_TURN_MARGIN_SEC } from './taskbar-helpers.js';

/** За сколько секунд до остывания карточка краснеет. */
const CACHE_RED_SEC = 900;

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
 *
 * Запоминается только запись не `idle` с `updated` новее метки больше запаса.
 * Одного `active` мало (в отличие от `newTurnSince`): дамп уже может нести
 * метку последней реплики, а запись ещё `active` — Stop-хук не успел или ход
 * прерван и ждёт `settleStale`. Такая метка живая, карточка должна покраснеть.
 */
function ownCache(id, cacheAt, record, spent) {
  if (!cacheAt) return {};
  const cacheOwn = { agentState: record?.state ?? null, agentUpdated: record?.updated ?? 0 };
  const later = cacheOwn.agentUpdated > cacheAt + NEW_TURN_MARGIN_SEC;
  if (later && cacheOwn.agentState !== 'idle') spent.set(id, cacheAt);
  return spent.get(id) === cacheAt ? {} : { cacheAt, cacheOwn };
}

/**
 * Красить ли карточку. `status` — статус карточки (`slotStatus`), `nowSec` —
 * на каждой сборке свой: флаг меняется от одного хода времени.
 */
function cacheRed(session, status, nowSec) {
  return !NOT_RED.has(status) && cacheWarnDue(session, CACHE_RED_SEC, nowSec, session?.cacheOwn);
}

export { CACHE_RED_SEC, ownCache, cacheRed };
