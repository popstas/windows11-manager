// src/claude-wt/dock/answer-checks.js
/**
 * Проверки ответа, общие у доски (`answers.js`) и ответов пикера по sessionId
 * (`session-answers.js`): отказ с причиной, сверка поля ввода и диалога на
 * экране. Чистые функции, без I/O. Проверка «активно другое окно» — только у
 * доски, её здесь нет.
 */

/**
 * Проверка не прошла, ничего не отправлено. `message` уходит в результат нажатия,
 * поэтому он всегда из кода модулей ответов. Чужой текст (заголовок панели,
 * stderr wezterm, исключение) может нести id сессии или путь — он в `detail`,
 * только для лога.
 */
class Refusal extends Error {
  constructor(message, detail = '') {
    super(message);
    this.detail = detail;
  }
}

/**
 * Причина отказа из исключения: готовая фраза `reason` и хвост для журнала
 * `tail`. Чужое исключение — `fallback`, его текст попадает только в хвост.
 */
function refusalOf(e, fallback = 'проверка сорвалась') {
  const { message: reason, detail } = e instanceof Refusal ? e : new Refusal(fallback, e.message);
  return { reason, tail: detail ? `: ${detail}` : '' };
}

const refuseIf = (bad, reason, detail) => {
  if (bad) throw new Refusal(reason, detail);
};

const squash = (text) => String(text).replace(/\s+/g, '');

/** Отправка началась: исключение — уже не отказ, а неясно, ушёл ли текст. */
async function settle(sending) {
  try {
    return await sending;
  } catch (e) {
    return { ok: false, unknown: true, reason: e.message };
  }
}

/**
 * Сессия ждёт человека в диалоге: запрос разрешения или плана (`question` от
 * уведомления) или AskUserQuestion (`active`, хук держит текст вопроса).
 */
const awaitsDialog = (found) => found?.state === 'question' || (found?.state === 'active' && Boolean(found.question));

/**
 * Текст вопроса AskUserQuestion из state.json (`questionText` у
 * `claudeWtWindowChoices`) или `''`. Пустой у диалога разрешения: так их и
 * различают.
 */
const dialogQuestionText = (found) => {
  const text = found?.questionText;
  return typeof text === 'string' && text.trim() ? text : '';
};

/** На экране тот же диалог (тело, вопрос, пункты), курсор не в поле ввода, под цифрой тот же пункт? */
const sameDialog = (dialog, action) => Boolean(dialog) && !dialog.typing
  && dialog.body === action.body && dialog.question === action.question
  && dialog.options.map((o) => o.text).join('\n') === action.options
  && dialog.options[Number(action.text) - 1]?.text === action.option;

/** Поле заканчивается этим текстом? Пробелы не считаются: длинный ввод переносится на новую строку. */
const endsWithText = (box, text) => squash(box).endsWith(squash(text));

// После `/compact` пауза между вставкой текста и Enter. Ждать текста в поле
// нельзя: сессия сжимается, а длинная вставка показывается заглушкой
// `[Pasted text …]`. Порядок байтов в pty сохраняется, пауза — запас на
// разбор вставки.
const PROMPT_ENTER_MS = 200;

export {
  Refusal, refusalOf, refuseIf, squash, settle, awaitsDialog, dialogQuestionText, sameDialog, endsWithText,
  PROMPT_ENTER_MS,
};
