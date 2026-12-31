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
 * тот гасит, лишь когда громкий итог уже видели (решение head 07.12), — и
 * только у сессий с вопросами (`agentAsks`, разрешение, AskUserQuestion).
 * Готовые без вопросов (кадр `review`, ADR 0004) и с флагом — по правилу
 * доски, иначе список проверки не пустеет и его топят тихие ходы.
 * Остальное действует: окно, дети, погашенные, `idle` только после
 * уведомления. Порядок общий: по давности (решение Стаса 07.12).
 *
 * Это список и доска. Кадр по прямой просьбе (`id`, `hwnd`) эти фильтры не
 * применяет: `readyWaits` с `direct`.
 */
import { quietHidesButton } from '../taskbar-helpers.js';

/**
 * Расширяет набор корневых отложенных id всеми их потомками по карте `heads`
 * (`{ [childId]: headId }`), с защитой от циклов. `closed` — id закрытых сессий:
 * такая гасит только себя, её живые потомки уже сами по себе.
 */
function expandSnoozed(snoozed, heads, closed = new Set()) {
  const out = new Set(snoozed ?? []);
  if (!out.size || !heads || typeof heads !== 'object') return out;
  for (const id of Object.keys(heads)) {
    if (out.has(id)) continue;
    const seen = new Set([id]);
    let cur = heads[id];
    while (typeof cur === 'string' && cur && !seen.has(cur)) {
      if (out.has(cur) && !closed.has(cur)) {
        for (const node of seen) out.add(node);
        break;
      }
      seen.add(cur);
      cur = heads[cur];
    }
  }
  return out;
}

/**
 * Ждёт ли сессия человека. `children` — id дочерних сессий (`childIds`),
 * `dimmed` — погашенных (`dimmedIds`), `snoozed` — отложенных (с потомками),
 * `wokenUnreadAt` — epoch-сек пробуждения snooze с возвратом в непрочитанные.
 */
function isWaiting(s, children = new Set(), dimmed = new Set(), {
  includeSeen = false, snoozed = new Set(), wokenUnreadAt = () => 0,
} = {}) {
  if (!s?.open || !s.windowId || snoozed.has(s.id)) return false;
  const wokenSec = Number(wokenUnreadAt(s.id)) || 0;
  const wokenUnread = wokenSec > 0 && wokenSec > (Number(s.focusedAt) || 0);
  const asks = s.agentState === 'question' || (s.agentState === 'active' && s.agentQuestionOpen === true);
  const relax = includeSeen && (asks || s.agentAsks === true);
  if (asks) return s.agentUnread === true || relax || wokenUnread || s.agentSeen !== true;
  return readyWaits(s, children, dimmed, { relax, wokenUnread });
}

/**
 * Ветка готовых: `review` или `idle` после уведомления, правило доски. `relax`
 * — снять «просмотрено» и тихий ход (только `isWaiting` у сессии с вопросами).
 * `wokenUnread` — проснувшийся snooze с возвратом в непрочитанные (снимает
 * «просмотрено», тихий ход, детей и погашенных, пока окно не получило фокус).
 * `direct` — кадр по прямой просьбе (`id`, `hwnd`): сессию назвал человек,
 * поэтому просмотр, тихий ход, дети и погашенные не фильтруют (в `waiting` их нет).
 */
function readyWaits(s, children = new Set(), dimmed = new Set(), { relax = false, direct = false, wokenUnread = false } = {}) {
  if (s?.agentState !== 'review' && s?.agentState !== 'idle') return false;
  if (s.agentUnread === true) return true;
  if (!direct) {
    if (!wokenUnread && (children.has(s.id) || dimmed.has(s.id))) return false;
    if (!relax && !wokenUnread && (s.agentSeen === true || quietHidesButton(s))) return false;
  }
  return s.agentState === 'review' || s.agentEvent === 'attention' || (wokenUnread && s.agentAsks === true);
}

/**
 * Ждущие по давности: `[{id, label, at}]`, самая давняя первая. `at` — время
 * конца хода или вопроса (последняя запись хука, `lastActivity`); без него —
 * в конце, при равенстве — по имени и id, чтобы порядок не прыгал.
 */
function waitingSessions(sessions, children = new Set(), dimmed = new Set(), {
  includeSeen = false, snoozed = new Set(), wokenUnreadAt = () => 0,
} = {}) {
  return (sessions ?? [])
    .filter((s) => isWaiting(s, children, dimmed, { includeSeen, snoozed, wokenUnreadAt }))
    .map((s) => ({ id: s.id, label: s.label ?? s.title ?? '', at: Number(s.lastActivity) || 0 }))
    .sort((a, b) => ((a.at || Infinity) - (b.at || Infinity))
      || a.label.localeCompare(b.label) || a.id.localeCompare(b.id));
}

/** Самая давняя ждущая, кроме `exceptId` (сессии активного окна), или `null`. */
function oldestWaiting(list, exceptId = null) {
  return (list ?? []).find((w) => w.id !== exceptId) ?? null;
}

export { expandSnoozed, isWaiting, readyWaits, waitingSessions, oldestWaiting };
