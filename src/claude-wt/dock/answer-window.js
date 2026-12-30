// src/claude-wt/dock/answer-window.js
/**
 * Окно Answer пикера на доске (ADR 0007). Пикер присылает свой вид
 * (`POST /claude-wt/answer-window`), здесь он проверяется и хранится, а из вида
 * выводится, что стоит на клавишах. Тексты вопросов и ответов сюда не
 * приходят: лишние поля тела отбрасываются.
 *
 * Вид действует, только пока активно окно из него: Answer без фокуса доску не
 * меняет, а убитый пикер не оставляет доску в его виде.
 *
 * Действие клавиши: `{kind: 'deck', do, arg?, hold?, label?, tone?, icon?,
 * holdIcon?, noHold?, badge?}`. `do` — из канала пикера; `list` и `answers` — просьбы
 * открыть окно, остальные — нажатия в открытом Answer.
 */

const VIEWS = ['choices', 'dialog', 'none'];
const FIELDS = ['', 'text', 'menu'];
const LETTER = /^[a-z0-9]{1,3}$/i;
const MAX_LETTERS = 20;
// Клавиш верхнего ряда.
const ROW = 5;

const isText = (v, max) => typeof v === 'string' && v.length > 0 && v.length <= max;
const isCount = (v) => Number.isSafeInteger(v) && v >= 0;

/** Тело → вид или `null`, если тело кривое. */
function parseView(body) {
  if (!body || typeof body !== 'object') return null;
  const {
    hwnd, boot, seq, id, view, letters, n, ready, last, field, sessionClosed = false, readOnly = false,
  } = body;
  const canSnooze = body.canSnooze === undefined ? !sessionClosed : body.canSnooze;
  const valid = Number.isSafeInteger(hwnd) && hwnd > 0
    && isText(boot, 64) && isCount(seq)
    && (id === null || isText(id, 128))
    && VIEWS.includes(view)
    && Array.isArray(letters) && letters.length <= MAX_LETTERS && letters.every((l) => typeof l === 'string' && LETTER.test(l))
    && (n === null || isCount(n))
    && typeof ready === 'boolean'
    && (last === null || (typeof last === 'string' && LETTER.test(last)))
    && FIELDS.includes(field)
    && typeof sessionClosed === 'boolean'
    && typeof readOnly === 'boolean'
    && typeof canSnooze === 'boolean';
  if (!valid) return null;
  return { hwnd, boot, seq, id, view, letters: [...letters], n, ready, last, field, sessionClosed, readOnly, canSnooze };
}

/**
 * `onChange` — вид сменился: служба будит долгие опросы. Повтор того же вида
 * (пикер шлёт его раз в 5 с) не в счёт.
 */
function createAnswerWindow({ winMan, onChange = () => {} }) {
  let state = null;

  return {
    /** `false` — тело кривое. Вид старше принятого от того же запуска пикера молча пропускается. */
    accept(body) {
      const next = parseView(body);
      if (!next) return false;
      // Другой `boot` принимается всегда: «прошлые» запуски не запоминаются —
      // ошибка в их порядке заперла бы живой пикер, а так его повтор через 5 с
      // всё чинит, и чужой `boot` в нажатии он отклоняет сам.
      if (next.boot === state?.boot && next.seq < state.seq) return true;
      const changed = JSON.stringify(next) !== JSON.stringify(state);
      state = next;
      if (changed) onChange();
      return true;
    },
    /** Вид открытого Answer, пока его окно активно; иначе `null`. */
    active() {
      return state?.id && winMan.getActiveWindowId() === state.hwnd ? state : null;
    },
  };
}

const deck = (fields) => ({ kind: 'deck', ...fields });

const SEEN = deck({ icon: 'eye', holdIcon: 'x', do: 'seen', hold: { do: 'end' } });
const NEXT = deck({ icon: 'next', holdIcon: 'prev', do: 'next', hold: { do: 'prev' } });
const ENTER = deck({ label: 'Enter', tone: 'enter', do: 'enter' });
const ESC = deck({ label: 'Esc', tone: 'esc', do: 'esc' });
const ACTION_ROW = [
  SEEN,
  NEXT,
  deck({ icon: 'term', label: 'show', do: 'open' }),
  deck({ icon: 'clock', label: 'snooze', do: 'snooze' }),
  deck({ icon: 'flag', label: 'status', do: 'status' }),
];
// У закрытой сессии пикер отклоняет «закрыть» и status; snooze разрешён для
// непрочитанных самозакрытых (`canSnooze: true`), остальные места — как у живой.
const CLOSED_ROW = [deck({ icon: 'eye', noHold: true, do: 'seen' }), NEXT, ACTION_ROW[2], null, null];

/**
 * Ряд действий: у сессии без вопросов и по «…» при вопросах. На кадре только
 * для чтения (`readOnly`) пикер отклоняет status; `canSnooze` включает клавишу
 * `snooze` на месте 4 (у закрытой по умолчанию выключена).
 */
function actionRow({ sessionClosed, readOnly, canSnooze = !sessionClosed }) {
  const row = sessionClosed
    ? [CLOSED_ROW[0], CLOSED_ROW[1], CLOSED_ROW[2], canSnooze ? ACTION_ROW[3] : null, null]
    : ACTION_ROW.map((action) => (action?.do === 'snooze' && !canSnooze ? null : action));
  return row.map((action) => (readOnly && action?.do === 'status' ? null : action));
}

/** Пять клавиш: действие на месте `at`, остальные пустые. */
const only = (at, action) => Array.from({ length: ROW }, (_, i) => (i === at ? action : null));

/** Клавиша Enter — место последнего выбранного варианта, как в терминале. */
function enterKeyAt({ letters, last }) {
  for (const list of [letters, [...'abcde']]) {
    const at = list.indexOf(last);
    if (at >= 0 && at < ROW) return at;
  }
  return 0;
}

/** Верхний ряд Answer: пять действий или `null` — пустая клавиша. */
function answerRow(view) {
  if (view.field === 'text') return [null, ENTER, ESC, null, null];
  if (view.field === 'menu') return only(2, ESC);
  if (view.view === 'none') return actionRow(view);
  if (view.ready) return only(enterKeyAt(view), ENTER);
  const actions = view.letters.slice(0, ROW).map((letter) => (view.view === 'dialog'
    ? deck({ label: letter, tone: 'dialog', do: 'option', arg: letter })
    : deck({ label: `${view.n ?? ''}${letter}`, tone: 'option', do: 'pick', arg: letter, hold: { do: 'comment', arg: letter } })));
  return Array.from({ length: ROW }, (_, i) => actions[i] ?? null);
}

/** Клавиши 6 и 7: вне Answer (`view` — `null`) список и Answer с числом. */
function tailRow(view, unread = 0) {
  if (!view) return [deck({ icon: 'list', do: 'list' }), deck({ icon: 'msg', badge: unread, do: 'answers' })];
  // На экране snooze и status страница листание отбрасывает.
  if (view.field === 'menu') return [null, null];
  return [view.field ? null : actionRow(view)[0], NEXT];
}

export { createAnswerWindow, parseView, answerRow, tailRow, actionRow };
