// src/claude-wt/dock/waiting.js
/**
 * «Ждёт меня» (этап 3, спека a): какая сессия ждёт человека дольше всех.
 * Чистые функции, без I/O: список сессий доска уже держит в памяти
 * (`createDock`, тот же снимок, что у слотов).
 *
 * Ждущая — открытое окно на этой машине и непросмотренное (решение coord
 * 04.12, «1a»): окно не выходило вперёд после записи хука (`agentSeen`) или в
 * слоте стоит «непросмотрено» новее фокуса (`agentUnread`). Просмотренный, но
 * не отвеченный вопрос не зовёт, как и на панели задач и в карточке слота
 * (`slotStatus`): иначе брошенная сессия навсегда заняла бы клавишу.
 * - Вопрос, который держит агента: запрос разрешения или плана
 *   (`state: question`) и AskUserQuestion (`active` + открытый вопрос).
 * - Готовая: `review` или `idle` после уведомления (`attention`), как
 *   `slotStatus`. Тихий ход не зовёт (`quietHidesButton`). Готовые дети head
 *   не зовут вовсе (решение coord, «2a»): они отчитываются своему head, и их
 *   конец хода не тихий. Вопросы детей зовут. Готовые погашенные (набор
 *   пикера, кнопка спрятана с панели задач, `dimmedIds`) тоже не зовут
 *   (решение coord, «3a»), их вопросы зовут.
 * `agentUnread` сильнее всего, кроме работы: отметку ставит человек или агент
 * нарочно.
 *
 * `includeSeen` (режим ответов пикера, настройка Стаса 07.12; доска его не
 * передаёт) снимает только фильтр «просмотрено»: `agentSeen` и тихий ход —
 * тот гасит, лишь когда громкий итог уже видели (решение head 07.12).
 * Остальное действует: окно, дети, погашенные, `idle` только после
 * уведомления. Добавленные флагом идут после тех, что ждут и без него.
 */
import { quietHidesButton } from '../taskbar-helpers.js';

/**
 * Ждёт ли сессия человека. `children` — id дочерних сессий (`childIds`),
 * `dimmed` — погашенных (`dimmedIds`).
 */
function isWaiting(s, children = new Set(), dimmed = new Set(), { includeSeen = false } = {}) {
  if (!s?.open || !s.windowId) return false;
  const unread = s.agentUnread === true;
  const asks = s.agentState === 'question' || (s.agentState === 'active' && s.agentQuestionOpen === true);
  const seen = !includeSeen && s.agentSeen === true;
  if (asks) return unread || !seen;
  if (s.agentState !== 'review' && s.agentState !== 'idle') return false;
  if (unread) return true;
  if (children.has(s.id) || dimmed.has(s.id) || seen || (!includeSeen && quietHidesButton(s))) return false;
  return s.agentState === 'review' || s.agentEvent === 'attention';
}

/**
 * Ждущие по давности: `[{id, label, at}]`, самая давняя первая. `at` — время
 * конца хода или вопроса (последняя запись хука, `lastActivity`); без него —
 * в конце, при равенстве — по имени и id, чтобы порядок не прыгал. С
 * `includeSeen` сначала ждущие и без флага, за ними добавленные им, внутри
 * каждой группы порядок тот же.
 */
function waitingSessions(sessions, children = new Set(), dimmed = new Set(), { includeSeen = false } = {}) {
  const rows = sessions ?? [];
  const byAge = (list) => list
    .map((s) => ({ id: s.id, label: s.label ?? s.title ?? '', at: Number(s.lastActivity) || 0 }))
    .sort((a, b) => ((a.at || Infinity) - (b.at || Infinity))
      || a.label.localeCompare(b.label) || a.id.localeCompare(b.id));
  const unseen = rows.filter((s) => isWaiting(s, children, dimmed));
  if (!includeSeen) return byAge(unseen);
  const added = rows.filter((s) => !unseen.includes(s) && isWaiting(s, children, dimmed, { includeSeen }));
  return [...byAge(unseen), ...byAge(added)];
}

/** Самая давняя ждущая, кроме `exceptId` (сессии активного окна), или `null`. */
function oldestWaiting(list, exceptId = null) {
  return (list ?? []).find((w) => w.id !== exceptId) ?? null;
}

export { isWaiting, waitingSessions, oldestWaiting };
