/**
 * Чистые решения «какие кнопки панели задач прятать» (без I/O): служба
 * (Task 4) собирает из них план DeleteTab/AddTab. Кнопку прячет погашенная
 * сессия, у которой нет сигнала человеку: вопрос или непросмотренный итог
 * кнопку возвращают — иначе их не увидеть.
 */
import { isSessionUuid } from './session-name-helpers.js';
import { quietHidesButton } from './taskbar-helpers.js';

/**
 * Набор sessionId из тела запроса `{ sessions: [...] }`; прочее отброшено. По
 * MQTT тело приходит строкой (client.js), по http — объектом: строка
 * разбирается, как в `parseCacheWarn`, а кривой JSON даёт пустой набор.
 */
function parseHideSet(body) {
  const out = new Set();
  let src = body;
  if (typeof body === 'string') {
    try { src = JSON.parse(body || '{}'); } catch { return out; }
  }
  const list = src && typeof src === 'object' ? src.sessions : null;
  if (!Array.isArray(list)) return out;
  for (const id of list) if (isSessionUuid(id)) out.add(id);
  return out;
}

/**
 * Сессия зовёт человека: вопрос или непросмотренное «готово». Тихий review
 * (head, ребёнок работает) — не сигнал, если итог последнего нетихого хода
 * просмотрен (`quietHidesButton`, решение head 26.11).
 *
 * У скрытой сессии (`background`) зовут ещё ошибка API и открытый вопрос при
 * любом состоянии (фоновый субагент переводит question в active), а свой итог —
 * и после перехода review в idle (хук делает это через минуту простоя). Итог
 * ребёнка (`child`) не зовёт: человеку отчитывается только сама сессия.
 */
function hasSignal(agent = {}, { background = false, child = false } = {}) {
  const { agentState, agentSeen, agentApiError, agentQuestionOpen, agentLoudUnseen } = agent ?? {};
  if (agentState === 'question') return true;
  if (background && (agentApiError || agentQuestionOpen)) return true;
  if (background && child) return false;
  if (background && agentState === 'idle' && agentLoudUnseen) return true;
  return agentState === 'review' && !agentSeen && !quietHidesButton(agent);
}

/**
 * Следующее состояние явной отметки. `hide` живёт, пока сессия не оживёт
 * после паузы: увидели не-active, потом active — отметка снимается (null).
 */
function nextExplicit(entry, agentState) {
  if (!entry || entry.mode !== 'hide') return entry;
  if (agentState !== 'active') return entry.sawIdle ? entry : { ...entry, sawIdle: true };
  return entry.sawIdle ? null : entry;
}

/**
 * Набор hwnd окон, кнопки которых должны быть спрятаны. `background` прячет
 * свёрнутое, а развёрнутое — только отложенное (`snoozed`) из набора пикера:
 * в наборе есть и просто старые сессии, их развёрнутое окно кнопку сохраняет.
 */
function wantedHidden({ sessions, set, explicitOf, signalOf, minimizedOf = () => true, snoozed = new Set() }) {
  const out = new Set();
  for (const { id, sessionId } of sessions) {
    if (signalOf(sessionId)) continue;
    const mode = explicitOf(sessionId)?.mode;
    const background = mode === 'background' && (minimizedOf(id) || (set.has(sessionId) && snoozed.has(sessionId)));
    if (mode === 'hide' || background || (!mode && set.has(sessionId))) out.add(id);
  }
  return out;
}

/**
 * Что сделать с кнопками: `remove` — спрятать, `add` — вернуть. Только окна,
 * что ещё есть (`present`). `reapply` — спрятать заново и уже спрятанные
 * (после перезапуска explorer кнопки возвращаются сами).
 */
function planTabs(hidden, wanted, present, reapply) {
  const byNum = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
  const remove = [...wanted].filter(h => present.has(h) && (reapply || !hidden.has(h))).sort(byNum);
  const add = [...hidden].filter(h => present.has(h) && !wanted.has(h)).sort(byNum);
  return { remove, add };
}

export { parseHideSet, hasSignal, nextExplicit, wantedHidden, planTabs };
