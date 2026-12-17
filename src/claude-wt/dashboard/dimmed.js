/**
 * Какие сессии дашборд гасит. Чистые функции, без I/O.
 *
 * Правило — как у строки ccfzf-picker (`frontend-src/stale-items.js`,
 * `isStale`): сессия молчит дольше порога или её окно свёрнуто. Свёрнутое окно
 * гасится без оглядки на возраст: это факт, а не догадка по времени.
 *
 * Сжатие (`agentCompactAt`: сжата и не продолжена) — тоже активность, возраст
 * отсчитывается от него, но порог свой и короткий, в минутах (решение Стаса
 * 18.12): контекст пуст, продолжения нет.
 *
 * Расхождения с пикером:
 * - выключателя нет: у пикера `stale.enabled` по умолчанию false, дашборд же
 *   гасит всегда (решение head 06.12), а возраст выключается огромным порогом;
 * - после сжатия у пикера действует обычный порог в часах.
 */

/** Порог по умолчанию, часы. То же число, что `stale.sessionHours` пикера. */
const STALE_HOURS = 2;

/** Порог по умолчанию для сжатой и не продолженной сессии, минуты. */
const COMPACT_STALE_MINUTES = 10;

/**
 * Прозрачность погашенной карточки. Сильнее, чем `stale.opacity` пикера (0.5):
 * дашборд смотрят издалека, и 0.5 там почти не отличалось от яркой (решение
 * Стаса 06.12: «всю карточку затенять и на 0.3»).
 */
const DIM_OPACITY = 0.3;

/** Порог из конфига: положительное конечное число, иначе умолчание. */
function thresholdOf(value, fallback) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

const staleHoursOf = (value) => thresholdOf(value, STALE_HOURS);
const compactStaleMinutesOf = (value) => thresholdOf(value, COMPACT_STALE_MINUTES);

/**
 * Момент сжатия у сжатой и не продолженной сессии, иначе 0. Метка приходит из
 * дампа и отстаёт от state.json: идущая работа или ход новее сжатия отменяют
 * её. `updated` для этого не годится — хук на PostCompact бывает ставит его
 * заново.
 */
function compactedAt(session) {
  const at = session?.agentCompactAt;
  if (!(at > 0) || session.agentState === 'active' || session.agentTurnAt > at) return 0;
  return at;
}

/**
 * Устарела ли сессия. `lastActivity`, `agentCompactAt` и `nowSec` —
 * epoch-секунды. Нулевое, пустое и будущее время — неизвестное, а не старое.
 * Граница включительно: ровно порог молчания — уже устарела.
 */
function isStale(session, nowSec, staleHours, compactStaleMinutes = COMPACT_STALE_MINUTES) {
  const compacted = compactedAt(session);
  const last = compacted || session?.lastActivity;
  if (typeof last !== 'number' || !Number.isFinite(last) || last <= 0) return false;
  const now = Number(nowSec);
  const threshold = compacted ? Number(compactStaleMinutes) * 60 : Number(staleHours) * 3600;
  return Number.isFinite(now)
    && now >= last
    && Number.isFinite(threshold)
    && threshold > 0
    && now - last >= threshold;
}

/**
 * Гасить ли блок сессии. `minimized` ставит список сессий по живому окну
 * (`openSessionMap` в view.js): bounds слота у свёрнутого окна прежние.
 */
function isDimmed(session, nowSec, staleHours, compactStaleMinutes) {
  if (session?.minimized === true) return true;
  return isStale(session, nowSec, staleHours, compactStaleMinutes);
}

export {
  STALE_HOURS, COMPACT_STALE_MINUTES, DIM_OPACITY, staleHoursOf, compactStaleMinutesOf, isStale, isDimmed,
};
