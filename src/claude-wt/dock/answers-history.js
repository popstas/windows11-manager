// src/claude-wt/dock/answers-history.js
/**
 * История значимых ответов в кадре `/claude-wt/session-answers`: пункты
 * `<id>.answers.json` (пишет хук ccfzf на stop, readAnswers) и текущий кадр
 * (`live`). Чистые функции: файлы и окна читает session-answers.js.
 */
const ANSWERED = 'после этого сообщения уже был ответ';
const NEWER = 'есть вопросы новее';

// Хук режет длинный текст и ставит «…»: answer.json (jq) и answers.json
// (python) режут на пару знаков по-разному.
const sameText = (a, b) => {
  const [x, y] = [a, b].map((s) => String(s ?? '').trim());
  if (!x || !y) return false;
  if (x === y) return true;
  if (!x.endsWith('…') || !y.endsWith('…')) return false;
  const [p, q] = [x, y].map((s) => s.slice(0, -1).trimEnd());
  return p.startsWith(q) || q.startsWith(p);
};

const repeats = (live, item) => (live.kind === 'choices' && live.choicesId === item.id)
  || (live.kind === 'review' && item.kind === 'marked' && sameText(live.text, item.text));

/**
 * Какой пункт показать и что про него известно.
 *
 * `live` — `{ kind, askKind, state, choicesId, text, at, blocked }` текущего
 * кадра; `blocked` — почему пункту сейчас нельзя ответить (окно, состояние).
 * `humanAt` — пункты раньше него отвечены. `item` — `null` у `live`; `closed` —
 * пункт отвечен (нажатию это `stale`, а не отказ).
 */
function historyOf(items, { live, humanAt = 0, entry } = {}) {
  const whole = { entry: 'live', item: null, history: null, readOnly: false, reason: null, closed: false };
  if (!items.length) return whole;
  const last = items.at(-1);
  const merged = repeats(live, last);
  const list = merged ? [...items.slice(0, -1), null] : [...items, null];
  const ids = list.map((it) => it?.id ?? 'live');
  const open = (it) => it.at >= humanAt;

  let pick = merged && entry === last.id ? 'live' : entry;
  if (!ids.includes(pick)) {
    // Живые вопросы, диалог и идущий ход важнее истории.
    const current = live.kind === 'choices' || live.askKind === 'dialog' || live.state === 'active' || live.state === 'question';
    // Пункты идут по времени: если последний отвечен, отвечены все.
    pick = current || !open(last) || merged ? 'live' : last.id;
  }

  const index = ids.indexOf(pick);
  const item = list[index];
  const shown = item ?? (merged ? last : null);
  const history = {
    index: index + 1,
    total: list.length,
    prev: ids[index - 1] ?? null,
    next: ids[index + 1] ?? null,
    at: shown?.at ?? live.at,
    kind: shown?.kind ?? null,
    id: shown?.id ?? null,
  };
  if (!item) return { ...whole, history };

  // Номера вопросов в разных сообщениях совпадают: печатать можно только на самые новые.
  const newer = item.kind === 'questions' && (
    items.slice(items.indexOf(item) + 1).some((it) => it.kind === 'questions' && open(it))
    || Boolean(live.choicesId && !items.some((it) => it.id === live.choicesId)));
  const closed = !open(item);
  const reason = (closed && ANSWERED) || (newer && NEWER) || live.blocked || null;
  return { entry: pick, item, history, readOnly: reason !== null, reason, closed };
}

/**
 * История самозакрытой сессии: живого кадра нет, по умолчанию последний пункт.
 * `null` — пунктов нет.
 */
function closedHistory(items, entry) {
  if (!items.length) return null;
  const found = items.findIndex((it) => it.id === entry);
  const index = found < 0 ? items.length - 1 : found;
  const item = items[index];
  return {
    entry: item.id,
    item,
    history: {
      index: index + 1,
      total: items.length,
      prev: items[index - 1]?.id ?? null,
      next: items[index + 1]?.id ?? null,
      at: item.at,
      kind: item.kind,
      id: item.id,
    },
  };
}

export { historyOf, closedHistory, ANSWERED, NEWER };
