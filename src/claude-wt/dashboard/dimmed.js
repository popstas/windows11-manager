/**
 * Какие сессии дашборд гасит. Чистые функции, без I/O.
 *
 * Правило — как у строки ccfzf-picker (`frontend-src/stale-items.js`,
 * `isStale`): сессия молчит дольше порога или её окно свёрнуто. Свёрнутое окно
 * гасится без оглядки на возраст: это факт, а не догадка по времени.
 *
 * Расхождения с пикером:
 * - выключателя нет: у пикера `stale.enabled` по умолчанию false, дашборд же
 *   гасит всегда (решение head 06.12), а возраст выключается огромным порогом;
 * - сжатия (`agentCompactAt` агрегатора) у менеджера нет, возраст считается
 *   только от `lastActivity`.
 */

/** Порог по умолчанию, часы. То же число, что `stale.sessionHours` пикера. */
const STALE_HOURS = 2;

/**
 * Прозрачность погашенной карточки. Сильнее, чем `stale.opacity` пикера (0.5):
 * дашборд смотрят издалека, и 0.5 там почти не отличалось от яркой (решение
 * Стаса 06.12: «всю карточку затенять и на 0.3»).
 */
const DIM_OPACITY = 0.3;

/** Порог из конфига: положительное конечное число, иначе умолчание. */
function staleHoursOf(value) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : STALE_HOURS;
}

/**
 * Устарела ли сессия. `lastActivity` и `nowSec` — epoch-секунды. Нулевое,
 * пустое и будущее время — неизвестное, а не старое. Граница включительно:
 * ровно `staleHours` молчания — уже устарела.
 */
function isStale(session, nowSec, staleHours) {
  const last = session?.lastActivity;
  if (typeof last !== 'number' || !Number.isFinite(last) || last <= 0) return false;
  const now = Number(nowSec);
  const threshold = Number(staleHours) * 3600;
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
function isDimmed(session, nowSec, staleHours) {
  if (session?.minimized === true) return true;
  return isStale(session, nowSec, staleHours);
}

export { STALE_HOURS, DIM_OPACITY, staleHoursOf, isStale, isDimmed };
