// src/claude-wt/dock/nav-row.js
/**
 * Ряд группы head на месте среднего ряда доски, пока открыто меню «ещё»
 * сессии S (решения Стаса 04.12 и 05.12, «1b»). Чистая функция: кто в ряду и
 * в каком порядке. Решение о составе ряда живёт только здесь.
 *
 * - Корень группы — самый верхний предок S по `parents` (id → id родителя,
 *   `headId` дампа). Обход защищён от цикла: на повторе он останавливается.
 * - S — корень (родителя нет): ряд — потомки S на любой глубине, сам S в ряд
 *   не входит.
 * - S — ребёнок (coord или исполнитель любой глубины): ряд — вся группа
 *   корня. Корень первым (клавиша «к head»), дальше его потомки на любой
 *   глубине; S стоит на своём месте среди них.
 * - Среди потомков coord (заголовок `co-*`) идут первыми, дальше остальные;
 *   внутри обеих частей — порядок слотов (`sort`, `compareSessions`).
 * - Только сессии с открытым окном (`open`). Корень без окна — ряд без него.
 * - Не больше `limit` сессий. S в ряду всегда: не влезла — вытесняет
 *   последнюю клавишу и встаёт на её место (порядок сохраняется: S и так
 *   стояла дальше всех вошедших).
 * - В ряду одна S — ряда нет: клавиша самой себя никуда не ведёт.
 * - Пусто — средний ряд не меняется (решает доска).
 */
import { compareSessions } from '../ha/session-groups.js';

const COORD_PREFIX = 'co-';

const titleOf = (s) => String(s?.label ?? s?.title ?? '');
const isCoord = (s) => titleOf(s).startsWith(COORD_PREFIX);

/** Самый верхний предок `id`; родителя нет — сам `id`. */
function rootOf(id, parents) {
  const seen = new Set([id]);
  let root = id;
  for (let up = parents[root]; up && !seen.has(up); up = parents[up]) {
    seen.add(up);
    root = up;
  }
  return root;
}

/** Потомки `id` на любой глубине, без самого `id`; цикл обходится один раз. */
function descendantsOf(id, parents) {
  const kids = new Map();
  for (const [child, parent] of Object.entries(parents)) {
    if (!kids.has(parent)) kids.set(parent, []);
    kids.get(parent).push(child);
  }
  const out = new Set();
  const seen = new Set([id]);
  const stack = [id];
  while (stack.length) {
    for (const child of kids.get(stack.pop()) ?? []) {
      if (seen.has(child)) continue;
      seen.add(child);
      out.add(child);
      stack.push(child);
    }
  }
  return out;
}

/**
 * @param {object} p
 * @param {object[]} p.sessions — сессии с `id`, `open`, `title`/`label` и
 *   полями порядка слотов.
 * @param {string|null} p.focusId — S, сессия открытого меню.
 * @param {Record<string,string>} p.parents — id → id родителя.
 * @param {number} p.limit — клавиш в ряду.
 * @param {string} [p.sort] — порядок слотов (`cfg.sort`).
 * @returns {object[]} сессии ряда по порядку; пусто — ряда нет.
 */
function navRow({ sessions, focusId, parents = {}, limit, sort }) {
  if (!focusId || !(limit > 0)) return [];
  const byId = new Map();
  for (const s of sessions ?? []) if (s?.id && s.open) byId.set(s.id, s);
  const root = rootOf(focusId, parents);
  const group = [...descendantsOf(root, parents)].map((id) => byId.get(id)).filter(Boolean);
  const bySort = (a, b) => compareSessions(a, b, sort);
  const coords = group.filter(isCoord).sort(bySort);
  const rest = group.filter((s) => !isCoord(s)).sort(bySort);
  const head = root !== focusId && byId.has(root) ? [byId.get(root)] : [];
  const row = [...head, ...coords, ...rest];
  const shown = row.slice(0, limit);
  const self = row.find((s) => s.id === focusId);
  if (self && !shown.includes(self)) shown.splice(limit - 1, 1, self);
  return shown.length === 1 && shown[0].id === focusId ? [] : shown;
}

export { navRow, rootOf, descendantsOf };
