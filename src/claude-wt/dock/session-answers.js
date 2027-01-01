// src/claude-wt/dock/session-answers.js
/**
 * Ответы из пикера по sessionId (ccfzf-picker, режим ответов): кадр вопросов
 * любой сессии этой машины и печать ответа в её окно WezTerm, не поднимая его.
 * Маршруты — `/claude-wt/session-answers` в http-server.js, только loopback.
 *
 * Кадр (`frame`): вопросы с вариантами (`choices`, тексты и `message` — текст
 * хода — из `<id>.asked.json`)
 * или диалог AskUserQuestion (`dialog`: вопрос, пункты и `message` из
 * `<id>.dialog.json` хука, вкладку выбирают подписи на экране; без файла —
 * вопрос из state.json, пункты с экрана), готовая сессия без вопросов
 * (`review`, ADR 0004: `text` — полный ответ из `<id>.answer.json` хука этого
 * хода, иначе `summary`; экран кадр не читает, только нажатие), иначе `none`
 * с причиной. Claude Code посреди хода — `none` с `notesOk: true`: напечатанное
 * он сам ставит в свою очередь. Диалог,
 * чей список Claude Code прокрутил в низком окне, отвечается только по сверке
 * видимого куска с файлом (ADR 0003). Окно — по `windowId` строки сессии, а не активное:
 * `claudeWtWindowChoices` должен вернуть ту же сессию, иначе окно у тёзки.
 * Проверки экрана — те же, что у доски (answer-checks.js, wezterm-screen.js):
 * поле ввода пустое, диалог тот же (`sameDialog`). Метка ответа (`hasMark`) у
 * вариантов отличает окно сессии от окна тёзки и не обязательна (26.12): не
 * видна — нужно, чтобы не было сессии-тёзки, а в нажатии ещё окна-тёзки и тот
 * же hwnd, что у кадра. Проверка «активно другое окно» — только у доски.
 *
 * История значимых ответов (`answers-history.js`): есть `<id>.answers.json` —
 * вместо живого кадра отдаётся пункт `entry` (без него — последний открытый), в
 * кадре `history` и `entry`, нет файла — `history: null`. Пункт `questions` —
 * кадр `choices`, `marked` — `review`; отвечать нельзя — `readOnly` и `reason`.
 * Нажатие пункта метку на экране не ищет (`inspectItem`): пункт открыт
 * (`humanAt`) и самый новый с вопросами, сессия `idle`/`review` или посреди хода
 * (`isBusy`), то же окно, не тёзка, поле пустое.
 *
 * Версия кадра своя, не доски: хэш содержимого вместе с парой сессия + `entry`,
 * новая — только когда сменилось содержимое (время, `history` и список ждущих не в
 * счёт), после перезапуска службы — та же. Под версией лежит снимок того, на что
 * отвечают: `choices.id` или вопрос диалога и его экран. Версию, которой служба не
 * помнит, `press` сверяет с кадром, собранным заново. Нажатие сразу гасит версию,
 * синхронно, до первого `await` после сверки: одна версия — одно нажатие. Погашенные
 * помнятся в памяти, то же содержимое после этого получает случайную версию.
 *
 * Нажатие (`press`) перед печатью строит кадр заново, мимо кешей:
 * - сменилось то, на что отвечают (`choices.id`, вопрос диалога; агент работает
 *   у Codex и agy) — 409 с новым кадром;
 * - вопрос тот же, а не прошла проверка окна или экрана (другая сессия в
 *   окне, тёзка при невидимой метке, поле не пустое, на экране не тот диалог) — `refused`.
 * Ответ на варианты — строка `1a 2b` вставкой в пустое поле и Enter, когда
 * текст лёг в поле; пункт диалога — цифра без вставки и без Enter. Строку
 * собирает модуль из `n` и букв кадра. Свободный текст — только `notes`
 * (аннотации пикера, 09.12): после строки пустая строка и `notes`, при пустых
 * `picks` — одна `notes`; в кадрах `choices` и `review` за это говорит
 * `notesOk: true`. Одна `notes` с `/` в начале — команда: проходит только с
 * `allowCommands: true` в теле (настройка пикера) и только у Claude Code, с `!`
 * — никогда. Отправленная команда вопрос отвеченным не помечает.
 * `compactFirst: true` (кадр с `compactOk`, агенты с `compactFirst` в
 * `vendors.js` — живые Claude Code, Codex и `agy` не посреди хода): сначала
 * `/compact` этим же путём, потом `notes` вставкой и Enter без сверки поля (у
 * строгих вендоров перед вставкой и перед вторым Enter сверяется ещё и
 * `samePane`); вопрос помечается отвеченным после второй половины.
 * У `review` — только `notes`, `picks: []`; перед печатью — окно этой сессии,
 * не тёзка, пустое поле, и сессия всё ещё `idle`/`review` с тем же `turnAt`,
 * иначе 409 (посреди хода — ниже).
 *
 * Посреди хода Claude Code (кадр снят при работе или работа началась после него)
 * метку не ищем, проверки — как у пункта истории: окно, не тёзка, пустое поле.
 * Выборы — только если вопросы всё ещё последние и без ответа, кадры готовой и
 * работающей — пока нет нового пункта истории (`turnAt` не сверяется).
 * Ответ такой отправки несёт `queued: true`; поле ввода после Enter пропало —
 * `unclear`. Отправка с кадра работающей вопросы отвеченными не помечает.
 * После Enter текст должен уйти из поля, иначе `unclear`. Неясная
 * отправка не повторяется (`unclear`). Отправка одна за раз: вторая во время
 * печати — `refused`, «идёт другая отправка», без ожидания.
 *
 * Отвеченный `choices.id` или ход готовой (`turnAt`) больше не отвечается
 * (кадр `none`, «ответ отправлен»), пока хук не сменит ответ: сразу после
 * Enter state.json ещё держит прежние вопросы. Отвеченный диалог — так же, `REPLY_HOLD_MS`.
 * Отвеченная сессия на `REPLY_HOLD_MS` выпадает из ждущих.
 *
 * `includeSeen` (`?includeSeen=1` у кадра, `includeSeen: true` в теле нажатия)
 * добавляет в `waiting` уже просмотренные с вопросом (готовые просмотренные —
 * нет), список один, по давности
 * (waiting.js). Флаг действует на этот запрос, в том числе на кадр в ответе
 * нажатия: по его `waiting` пикер переходит дальше. Без флага — как прежде.
 *
 * `hwnd` (`?hwnd=N` у кадра без `id`) — окно, бывшее впереди при хоткее ответов
 * пикера (решение Стаса 16.12): сессия этого окна (`windowId` строки) идёт
 * первой с `active: true`, если её кадр не `none` (готовая тоже — просмотренная,
 * тихая, ребёнок head, погашенная) или это `none` с `notesOk` (Claude Code посреди
 * хода, решение Стаса 26.12);
 * иначе обычный порядок. `waiting` и версия кадра от `active` не зависят.
 *
 * Закрытой сессии на последнем сообщении (кадр `resumable`) не печатают:
 * Send поднимает её свёрнутой и отдаёт ответ первым сообщением
 * (resume-answer.js, ADR 0006).
 *
 * Фонового опроса нет: окна, состояние и экран читаются только по запросу.
 * Показ кадра просмотром не считается и `session-seen` не шлёт.
 */
import { createHash, randomUUID } from 'node:crypto';
import { canAnswer, validVendorTurn } from '../progress-helpers.js';
import { vendorOf, recordForSource, isStrictVendor, isTurnSource, guardTurnIdOf } from '../vendors.js';
import { isWeztermPath } from '../taskbar-helpers.js';
import { stripTitleDecoration } from '../title-helpers.js';
import { pickPane, dialogOptions, scrolledDialog, ASK_HEADER } from '../wezterm-screen.js';
import { inputBox, inputBoxState, sameInput, landedOpaque, hasMark } from '../vendor-screen.js';
import {
  readAsked as readAskedFile, readDialog as readDialogFile, readAnswer as readAnswerFile, readAnswers as readAnswersFile,
} from '../asked.js';
import { createProgressReader } from '../progress.js';
import { historyOf, closedHistory, NEWER } from './answers-history.js';
import { awaitsDialog, dialogQuestionText, sameDialog, settle, squash, PROMPT_ENTER_MS } from './answer-checks.js';
import { expandSnoozed, readyWaits, waitingSessions } from './waiting.js';
import { createReplyGuard } from './reply-guard.js';

const REPLY_HOLD_MS = 3000;
// Вставка ложится в поле не сразу: ждать её перед Enter не дольше. С запасом
// на 8000 символов `notes` через ConPTY и ssh и на лаг связи; на успехе
// ожидание не растёт.
const WAIT_MS = 4000;
// После Enter поле пустеет сразу: ждать этого не дольше.
const LEFT_WAIT_MS = 500;
// Пикер ждёт ответа на нажатие 10 с: ожидания печати кончаются к этому сроку от
// начала нажатия, остальное — на кадр в ответе.
const PRESS_BUDGET_MS = 6000;
const WAIT_STEP_MS = 50;
// После цифры диалога экран сменится не сразу: новый кадр — когда сменился.
const DIALOG_WAIT_MS = 1000;
const DIALOG_STEP_MS = 100;
const MAX_SESSIONS = 100;

const isText = (v) => typeof v === 'string';
const NAMESAKE = 'у сессии есть тёзка, окно не однозначно';
const PROMPT_UNSENT = '/compact нажат, промпт нет: посмотрите на поле ввода';
const CLOSED = 'сессия закрыта';
const NO_WINDOW = 'окна нет';
const versionKey = (id, entry) => `${id}\n${entry}`;
const STATE_REASONS = { active: 'агент работает', question: 'открыт диалог в окне сессии' };
/** Claude Code посреди хода без диалога: отправленное с Enter он сам ставит в очередь. */
const isBusy = (found) => found?.state === 'active' && !found.question && vendorOf(found.vendor).id === 'claude';
const turnAtOf = (found) => Number(found?.turnAt) || 0;

// `notes` — свободный текст пикера, едет в чужой терминал вставкой: ESC
// (`\x1b[201~` закрыл бы вставку, хвост пошёл бы клавишами) и прочие
// управляющие, кроме `\n` и `\t`, — 400. C1 тоже: `\x9b` — 8-битный CSI.
const NOTES_MAX = 8000;
// eslint-disable-next-line no-control-regex -- ищем именно управляющие
const CONTROL = /[\x00-\x08\x0b-\x1f\x7f-\x9f]/u;
// Невидимые, которые Claude Code вырезает по первому Enter («Removed 1
// invisible character … Enter to send»), съедая отправку (проба 2.1.340,
// 09.12). ZWJ (U+200D) и вариантные селекторы не тут: внутри эмодзи Claude
// Code их не трогает; одиночный ZWJ ловит сверка поля после Enter.
// eslint-disable-next-line no-misleading-character-class -- символы по одному, не сочетания
const INVISIBLE = /[\u00ad\u034f\u115f\u1160\u180b-\u180f\u200b\u200c\u200e\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\u3164\ufeff\uffa0]/gu;
// Сообщение с `!` в начале переводит поле в shell-режим, `/команда` — выполняется
// (проба 09.12). Невидимый префикс Claude Code вырезает, поэтому — 400. `/`
// пропускает `allowCommands: true` (настройка пикера), `!` — никогда.
const COMMAND_START = /^\s*[!/]/u;
const SLASH_START = /^\s*\//u;
// Команду из свёрнутой вставки Claude Code отдаёт агенту обычным текстом (проба
// 2.1.356, 22.12): имя набирается клавишами, аргументы — вставкой.
const COMMAND_HEAD = /^(\/[\p{L}\p{N}_:.-]+)\s+(\S[\s\S]*)$/u;

// Ввод, кончающийся на `@путь`, держит открытой подсказку файлов: первый Enter принял бы её, а не отправил.
const closeAtPath = (text) => (/(?<!\S)@\S+$/u.test(text) ? `${text} ` : text);

/** `notes` тела в том виде, в каком печатается: `\r\n` и `\r` → `\n`, без невидимых; нет поля — `''`. */
const notesOf = (body) => (isText(body?.notes) ? body.notes.replace(/\r\n?/g, '\n').replace(INVISIBLE, '') : '');

/**
 * Тело `press` не того вида — причина для 400, иначе `null`. Сверка с кадром — в `press`.
 * `kind` — вид кадра этой версии, если он известен: выбрать вариант предлагается
 * только у `choices`, у остальных вариантов нет.
 */
function badPressBody(body, { kind = null } = {}) {
  if (!body || typeof body !== 'object') return 'тело не объект';
  if (!isText(body.id) || !body.id) return 'нет id';
  if (!isText(body.version) || !body.version) return 'нет version';
  if (body.entry !== undefined && (!isText(body.entry) || !body.entry)) return 'entry не строка';
  if (body.notes !== undefined) {
    if (!isText(body.notes)) return 'notes не строка';
    if (body.notes.length > NOTES_MAX) return `notes длиннее ${NOTES_MAX} символов`;
    if (CONTROL.test(notesOf(body))) return 'notes: управляющие символы, кроме \\n и \\t';
  }
  if (body.compactFirst !== undefined && typeof body.compactFirst !== 'boolean') return 'compactFirst не булев';
  if (body.compactFirst && body.picks?.length) return 'compactFirst: только notes, без picks';
  const notes = notesOf(body);
  if (!Array.isArray(body.picks) || (!body.picks.length && !notes.trim())) return 'picks не непустой массив и notes пустая';
  const slash = SLASH_START.test(notes);
  if (!body.picks.length && COMMAND_START.test(notes) && !(slash && body.allowCommands === true)) {
    const why = slash
      ? 'starts with /: Claude Code would run it as a command. Turn on "Allow replies starting with /" in the picker settings (Answers)'
      : 'starts with !: Claude Code would run it as a shell command';
    return kind === 'choices' ? `Annotation ${why}, pick an option too, or rephrase.` : `Reply ${why}, or rephrase it.`;
  }
  const pick = (p) => p && typeof p === 'object'
    && ((Number.isInteger(p.n) && isText(p.letter) && p.option === undefined)
      || (Number.isInteger(p.option) && p.n === undefined && p.letter === undefined));
  if (!body.picks.every(pick)) return 'picks: нужны {n, letter} или {option}';
  return null;
}

// Длинную вставку Claude Code сворачивает в плашку: от 3 переводов строки
// `[Pasted text #N +M lines]`, M — число `\n`; длиннее ~800 символов —
// тоже, без переводов `[Pasted text #N]` (проба 2.1.340, 09.12: 700 — нет,
// 900 — да). `\r\n` он считает за 2, поэтому переводы приводятся к `\n`
// до вставки; WezTerm на nb их не канонизирует (живая проверка 09.12: 3
// перевода — `+3 lines`, 2 — развёрнуто).
const PASTED = /^\[Pasted text #\d+(?: \+(\d+) lines)?\]$/u;
const COLLAPSE_LINES = 3;
const COLLAPSE_CHARS = 700;

/**
 * Поле ввода показывает ровно этот текст: тот же без пробелов или одну плашку
 * свёрнутой вставки с его числом строк, если такой текст сворачивается.
 * Чужой текст рядом с плашкой — нет.
 */
function landedAs(box, text, vendor = 'claude', head = '') {
  if (sameInput(box, head + text, vendor)) return true;
  if (isStrictVendor(vendor) || !box.startsWith(head)) return false;
  // `head` — набранное имя команды: плашка стоит за ним, `text` — только вставка.
  const m = PASTED.exec(box.slice(head.length));
  if (!m) return false;
  const lines = (text.match(/\n/g) ?? []).length;
  if (lines < COLLAPSE_LINES && text.length <= COLLAPSE_CHARS) return false;
  return m[1] === undefined ? lines === 0 : Number(m[1]) === lines;
}

/**
 * Ждёт ли строка сессии ответа, который модуль умеет печатать: варианты,
 * диалог с текстом или готовая (`review`/`idle` из `waitingSessions`, правило
 * доски там уже применено; кадр `review` решает `inspect`).
 */
const askable = (s) => s.agentAsks === true
  || ((s.agentState === 'active' || s.agentState === 'question') && s.agentQuestionOpen === true)
  || s.agentState === 'review' || s.agentState === 'idle';
const isReady = (state) => state === 'review' || state === 'idle';
/** Почему по состоянию сессии пункту истории не ответить; `null` — можно. */
const notReady = (state) => (isReady(state) ? null : STATE_REASONS[state] ?? 'сессия не ждёт ответа');

/**
 * Можно ли сжать перед текстом: только живой последний ответ агента с
 * `compactFirst: true` в `vendors.js`, не пункт истории. У живого `choices` и
 * `review` агент не посреди хода.
 */
const canCompact = (seen) => (seen.kind === 'review' || seen.kind === 'choices')
  && !seen.item && !seen.closed && !seen.resumable && vendorOf(seen.ask?.vendor).compactFirst === true;

/** Пункт истории в том виде, в каком его видят `remember` и `press`. */
function itemSeen(base, item, hwnd, vendor = 'claude', turn = {}) {
  const common = { base, item, hwnd };
  const meta = {
    ...(turn.source ? { source: turn.source } : {}),
    ...(turn.turnId !== undefined ? { turnId: turn.turnId } : {}),
    ...(turn.turnAt !== undefined ? { turnAt: turn.turnAt } : {}),
  };
  if (item.kind === 'marked') {
    return {
      ...common, kind: 'review', text: item.text, textFrom: 'answer',
      ask: { kind: 'review', identity: `entry:${item.id}`, vendor, ...meta },
    };
  }
  const choices = { id: item.id, questions: item.questions.map((q) => ({ n: q.n, options: Object.keys(q.options) })) };
  return {
    ...common, kind: 'choices', questions: questionsOf(choices, item),
    ...(isText(item.message) && item.message ? { message: item.message } : {}),
    ask: { kind: 'choices', identity: `choices:${item.id}`, choices, vendor, ...meta },
  };
}

/** Вопросы кадра: номера и буквы — из `choices`, тексты — из asked.json, если они строки. */
function questionsOf(choices, asked) {
  const byN = new Map((asked?.questions ?? []).filter((q) => q && typeof q === 'object').map((q) => [q.n, q]));
  return choices.questions.map(({ n, options }) => {
    const q = byN.get(n);
    const texts = q?.options && typeof q.options === 'object' ? q.options : {};
    return {
      n,
      text: isText(q?.text) ? q.text : null,
      options: options.map((letter) => ({ letter, text: isText(texts[letter]) ? texts[letter] : null })),
      recommended: options.includes(q?.recommended) ? q.recommended : null,
    };
  });
}

// Пункты, которые на вопрос не отвечают: свой текст (цифра переводит курсор в
// поле) и «Chat about this» (вопрос закрывается без ответа, дальше нужен
// набор). В кадре их нет, номера остальных — как на экране.
// «Type something else» — так в 2.1.340 (снимок nb 09.12).
const AUX_OPTION = /^(?:\[.\]\s*)?(?:Type something(?:\.| else)?|Chat about this|Tell Claude what to change)$/u;

/** Подпись диалога на экране: по ней узнаётся уже отвеченный. Номера — у прокрученного они не с 1. */
const dialogSig = (d) => JSON.stringify([d.body, d.question, d.options.map((o) => [o.n, o.text])]);

const MAX_TAB_OPTIONS = 9;
// Пункт своего текста: AskUserQuestion ставит его сразу за вариантами.
const FREE_OPTION = /^(?:Type something(?:\.| else)?|Tell Claude what to change)$/u;
const AMBIGUOUS = Symbol('ambiguous');
const sameLabel = (shown, label) => squash(shown) !== '' && squash(shown) === squash(label);
// Целый диалог показывает первую строку подписи: длинная переносится. Нажатие там сторожит `sameDialog`.
const labelStarts = (shown, label) => squash(shown) !== '' && squash(label).startsWith(squash(shown));

/** Вкладка файла хука: `{ header, question, labels, multiSelect }` или `null`, если она не того вида. */
function tabOf(q) {
  if (!q || typeof q !== 'object' || !isText(q.question) || !q.question.trim() || !Array.isArray(q.options)) return null;
  const labels = q.options.map((o) => (o && isText(o.label) && o.label.trim() ? o.label : null));
  if (!labels.length || labels.length > MAX_TAB_OPTIONS || labels.includes(null)) return null;
  return { header: isText(q.header) ? q.header.trim() : '', question: q.question, labels, multiSelect: q.multiSelect === true };
}


/**
 * Совпал ли экран с вкладкой. Целый диалог: пункты без «Type something» и
 * «Chat about this» — подписи вкладки по порядку (на экране — начало подписи). Прокрученный список
 * (ADR 0003): над пунктами строка `Ask · <header>` с header вкладки и под ней
 * ровно вопрос вкладки (переносы не считаются); видимые `N. подпись` равны
 * подписям `N` вкладки (хоть один из 1..k). За вариантами допускается только
 * пункт своего текста `k+1` (решение head 09.12): он пропускается, в кадр не идёт.
 */
function screenMatches(screen, tab) {
  const k = tab.labels.length;
  if (!screen.scrolled) {
    // Над пунктами — конец вопроса вкладки: подписи одни у чужого диалога (разрешения) не годятся.
    if (!squash(screen.question) || !squash(tab.question).endsWith(squash(screen.question))) return false;
    const real = answerOptions(screen);
    return real.length === k && real.every((o, i) => o.n === i + 1 && labelStarts(o.text, tab.labels[i]));
  }
  const [head, ...question] = screen.body.split('\n');
  const header = ASK_HEADER.exec(head)?.[1];
  if (!tab.header || header?.trim() !== tab.header || squash(question.join('')) !== squash(tab.question)) return false;
  return screen.options.some((o) => o.n <= k)
    && screen.options.every(({ n, text }) => (n <= k ? sameLabel(text, tab.labels[n - 1]) : n === k + 1 && FREE_OPTION.test(text)));
}

/**
 * Пункты целого диалога, которые отвечают на вопрос: без «Type something» и
 * «Chat about this», а у `Ask · …` (2.1.340) — и без последнего: это поле
 * своего текста, его подпись заменяет набранный черновик.
 */
const answerOptions = (d) => {
  const ask = ASK_HEADER.test(d.body.split('\n')[0]);
  const last = d.options.at(-1)?.n;
  return d.options.filter((o) => !AUX_OPTION.test(o.text) && !(ask && o.n === last));
};

/** Вкладка файла, которая на экране: одна — она, ни одной — `null`, две и больше — `AMBIGUOUS`. */
function tabOnScreen(questions, screen) {
  const found = questions.map(tabOf).filter((t) => t && screenMatches(screen, t));
  if (found.length > 1) return AMBIGUOUS;
  return found[0] ?? null;
}

/** Нажатие пункта `option` экранного диалога — в форме, которую сверяет `sameDialog`. */
const dialogAction = (d, option) => ({
  text: String(option), option: d.options[option - 1]?.text, options: d.options.map((o) => o.text).join('\n'),
  body: d.body, question: d.question,
});

/**
 * На что отвечают по state.json: `{kind, identity, …}` или `{reason}`, если отвечать не на что.
 * `ready` — сессия готовая (решает `inspect` по строке): без
 * вопросов и в `idle`/`review` — кадр `review`. Identity по `turnAt` (начало
 * хода), а не `lastActivity`: тот сдвигается, когда `review` через минуту
 * становится `idle` по `attention`, и набранный ответ получил бы 409 (ADR 0004).
 */
function askOf(found, { ready = false } = {}) {
  const agent = vendorOf(found?.vendor);
  if (!agent.inputBox) return { reason: `агент ${agent.name} не поддерживается` };
  if (!validVendorTurn(found)) return { reason: `данные хода ${agent.name} не согласованы` };
  const turn = {
    vendor: agent.id,
    ...(isTurnSource(found.source) ? { source: found.source, turnId: found.turnId } : {}),
  };
  if (canAnswer(found)) return { kind: 'choices', identity: `choices:${found.choices.id}`, choices: found.choices, ...turn };
  if (awaitsDialog(found)) {
    if (!agent.dialog) return { reason: `диалог ${agent.name} не поддерживается` };
    const question = dialogQuestionText(found);
    if (!question) return { reason: 'диалог разрешения не поддерживается' };
    return { kind: 'dialog', identity: `dialog:${question}`, question };
  }
  // Без `turnAt`: его двигает и доставка из очереди посреди хода.
  if (isBusy(found)) return { kind: 'busy', identity: 'busy', ...turn };
  if (ready && isReady(found.state)) {
    const turnAt = turnAtOf(found);
    return { kind: 'review', identity: `review:${turn.turnId || turnAt}`, turnAt, ...turn };
  }
  return { reason: found.state === 'active' ? 'агент работает' : 'нет вопросов' };
}

function createSessionAnswers({
  winMan, wezterm, log = () => {}, childIds = () => new Set(), dimmedIds = () => new Set(),
  snoozedIds = () => new Set(), wokenUnreadAt = () => 0,
  now = Date.now, randomId = randomUUID, sleep = (ms) => new Promise((r) => { setTimeout(r, ms); }),
  readAsked = readAskedFile, readDialog = readDialogFile, readAnswer = readAnswerFile, readAnswers = readAnswersFile,
  readProgress = ((reader) => (dir, id, opts) => reader.read(dir, id, opts))(createProgressReader()),
  replyGuard = createReplyGuard(),
  markSeen = async () => {},
  closed = { unread: () => [], find: () => null, isUnread: () => false },
  resume = null,
}) {
  // versionKey(sessionId, entry) ('' — кадр «никто не ждёт») → { content, version, seen }.
  const versions = new Map();
  // Погашенные нажатием версии.
  const spent = new Set();
  // sessionId → когда модулем отправлен ответ: ждущие его пропускают.
  const repliedAt = new Map();
  // sessionId → отвеченный identity (`choices:<id>`, `review:<turnAt>`); sessionId → { sig, at } отвеченного диалога.
  const answeredIds = new Map();
  const strictAnsweredIds = new Map();
  const uncertainIds = new Map();
  const answeredDialog = new Map();
  // sessionId → `at` самого нового пункта истории на момент отправки ответа:
  // такие пункты отвечены, пока хук не сдвинул `humanAt`. Часы pc-virt, не свои.
  const closedUpTo = new Map();
  let busy = false;
  // Номер сборки кадра и последний записанный на сессию: медленная старая
  // сборка не перебивает версию новой.
  let frameSeq = 0;
  const publishedSeq = new Map();

  const note = (text, level = 'info') => log(`session-answers: ${text}`, level);
  const held = (id) => now() - (repliedAt.get(id) ?? -Infinity) < REPLY_HOLD_MS;
  const trim = (map) => { while (map.size > MAX_SESSIONS) map.delete(map.keys().next().value); };

  function sessionsOrThrow(opts) {
    const res = winMan.claudeWtSessions(opts);
    if (!res?.ok) throw new Error(res?.reason ?? 'нет ответа');
    const rows = res.sessions ?? [];
    const heads = {};
    for (const s of rows) if (typeof s.headId === 'string' && s.headId && s.headId !== s.id) heads[s.id] = s.headId;
    return { rows, heads: { ...heads, ...(res.heads ?? {}) }, closed: res.closed };
  }

  // Показ кадра берёт список из кеша службы: чтение мимо него вешало кадр на
  // сетевом диске. `fresh` — нажатие и кадр его ответа, они читают заново.
  function readSessions({ fresh = false } = {}) {
    try {
      return sessionsOrThrow({ openOnly: true, ...(fresh ? { oneOff: true } : {}) });
    } catch (e) {
      note(`список сессий не прочитан — ${e.message}`, 'warn');
      return { rows: [], heads: {} };
    }
  }

  const readRows = (opts) => readSessions(opts).rows;

  /**
   * Причина не печатать, если окно не однозначно: другое окно терминала с тем
   * же заголовком, окна не перечислены или своего среди них нет; иначе `null`.
   * Только в нажатии: обход всех окон.
   */
  function twinWindow(hwnd, title) {
    const own = stripTitleDecoration(title);
    let ids = null;
    try { ids = winMan.getVisibleWindowIds(); } catch { ids = null; }
    if (!Array.isArray(ids) || !ids.includes(hwnd)) return 'окна не сверены, окно не однозначно';
    const terminal = (w) => (typeof winMan.isTerminalWindow === 'function' ? winMan.isTerminalWindow(w) : isWeztermPath(w.path));
    try {
      const twin = ids.some((wid) => {
        if (wid === hwnd) return false;
        const w = winMan.getWindowById(wid);
        return Boolean(w) && terminal(w) && stripTitleDecoration(w.getTitle()) === own;
      });
      return twin ? NAMESAKE : null;
    } catch {
      return 'окна не сверены, окно не однозначно';
    }
  }

  const hasNamesake = (r, rows) => Boolean(r) && rows.some((o) => o.id !== r.id && o.open !== false && o.windowId
    && (o.title ?? o.label) === (r.title ?? r.label));
  const humanAtOf = (id, progress) => Math.max(progress?.humanAt || 0, (closedUpTo.get(id) ?? -1) + 1);

  /** Панель сессии и её экран: `{ ctx }` или `{ reason, detail }`. */
  async function readScreen(win, hwnd, found) {
    const pid = win.processId;
    const list = await wezterm.list(pid);
    if (!list.ok) return { reason: 'экран не прочитан', detail: list.reason };
    const picked = pickPane(list.out, [found.title]);
    if (picked.error) return { reason: 'в окне не та панель или их несколько', detail: picked.error };
    const shown = await wezterm.getText(pid, picked.pane);
    if (!shown.ok) return { reason: 'экран не прочитан', detail: shown.reason };
    return { ctx: { pid, pane: picked.pane, hwnd, winTitle: win.getTitle(), raw: shown.out, vendor: vendorOf(found.vendor).id, title: found.title } };
  }

  /** Почему в это поле не напечатать: его нет или оно не пустое; `null` — можно. */
  function boxReason(ctx) {
    const box = inputBox(ctx.raw, ctx.vendor);
    if (box === null) return 'на экране нет поля ввода';
    return box === '' ? null : 'поле ввода не пустое';
  }

  const inWezterm = (s) => {
    const win = s?.windowId ? winMan.getWindowById(s.windowId) : null;
    return Boolean(win) && isWeztermPath(win.path);
  };

  /**
   * Общее у ждущих кадра и значка трея, без экрана: правила доски
   * (`waitingSessions`), есть что отвечать, только что не отвечена, окно WezTerm.
   */
  function* candidates(rows, includeSeen, heads = {}, closedIds) {
    const byId = new Map(rows.map((s) => [s.id, s]));
    const snoozed = expandSnoozed(snoozedIds(), heads, closedIds);
    for (const w of waitingSessions(rows, childIds(), dimmedIds(), { includeSeen, snoozed, wokenUnreadAt })) {
      const s = byId.get(w.id);
      if (askable(s) && !held(w.id) && inWezterm(s)) yield { w, s };
    }
  }

  /** Самозакрытые с непрочитанным итогом — в очереди после всех живых. */
  const closedWaiting = (rows) => closed.unread(rows).map(({ id, name }) => {
    const r = rows.find((s) => s.id === id);
    return { id, name: (r?.label ?? r?.title) || name, closed: true };
  });

  /**
   * Ждущие для значка трея пикера, опрос раз в 5 с: ни кадра, ни экрана, список
   * через кеш службы (без `oneOff`). Отказ чтения — исключение, а не пустой список.
   */
  function waiting() {
    const { rows, heads, closed: gone } = sessionsOrThrow({ openOnly: true });
    return [...Array.from(candidates(rows, false, heads, gone), ({ w }) => ({ id: w.id, name: w.label })), ...closedWaiting(rows)];
  }

  /**
   * Ждущие, на которых можно ответить: правила доски (`waitingSessions`),
   * вопрос с вариантами или диалог с текстом, окно WezTerm. У диалога экран
   * читается тут же (только у них и только по запросу): multiSelect и прочие
   * `none` не в списке. Прочитанное кладётся в `seen` — кадр его не читает
   * второй раз. `includeSeen` — и уже просмотренные с вопросами. Готовые
   * (кадр `review`) экран тут не читают и answer.json тоже: текст — только у
   * цели кадра (`withText`).
   */
  async function waitingOf(rows, seen, includeSeen, heads = {}, gone) {
    const out = [];
    for (const { w, s } of candidates(rows, includeSeen, heads, gone)) {
      if (s.agentAsks !== true || uncertainIds.has(w.id) || strictAnsweredIds.has(w.id) || replyGuard.hasSession(w.id)) {
        const inspected = await inspect(w.id, rows);
        seen.set(w.id, inspected);
        if (inspected.kind === 'none') continue;
      }
      out.push({ id: w.id, name: w.label });
    }
    return [...out, ...closedWaiting(rows)];
  }

  /**
   * Сессия, её окно, состояние и экран: `{ base, kind, reason?, ask?, windowFail?, ctx?, ... }`.
   * `ask` — на что отвечают (`identity`), есть, если состояние ждёт ответа.
   * `windowFail` — окна нет, не WezTerm или в окне другая сессия (`twin`).
   * `press` — проверка нажатия: готовой считается любая `idle`/`review` (отметка
   * «просмотрено» после кадра нажатие не отменяет), и у `review` читается экран.
   * Готовая по прямой просьбе (`direct`) открывается и просмотренная, тихая,
   * ребёнок head или погашенная: фильтры `waiting` применены до вызова.
   */
  async function inspect(id, rows, { fresh = false, press = false } = {}) {
    const r = rows.find((s) => s.id === id);
    const base = { id, name: r ? (r.label ?? r.title ?? '') : '', state: r?.agentState ?? '', at: Number(r?.lastActivity) || 0 };
    const none = (reason, extra = {}) => ({ base, kind: 'none', reason, ...extra });
    if (!r?.windowId) return none('окна нет', { windowFail: true });
    const win = winMan.getWindowById(r.windowId);
    if (!win) return none('окна нет', { windowFail: true });
    // `lost` — окно мёртвое: для кадра его нет, и печатать в него нечего.
    if (resume?.target(id)?.lost) return none(NO_WINDOW, { windowFail: true });
    if (!isWeztermPath(win.path)) return none('не WezTerm', { windowFail: true });
    const found = winMan.claudeWtWindowChoices({ id: r.windowId, title: win.getTitle() }, { fresh });
    if (!found || found.sessionId !== id) return none('окна нет', { windowFail: true, twin: Boolean(found) });
    if (found.state) base.state = found.state;

    const ask = askOf(found, { ready: press || readyWaits(r, undefined, undefined, { direct: true }) });
    if (!ask.kind) return none(ask.reason);
    const shared = isStrictVendor(ask.vendor) ? replyGuard.state(id, guardTurnIdOf(ask)) : null;
    if (shared === 'unclear') return none('отправка не подтверждена: проверьте поле сессии', { ask });
    if (shared === 'sent') return none('ответ отправлен', { ask });
    if (uncertainIds.get(id) === ask.identity) return none('отправка не подтверждена: проверьте поле сессии', { ask });
    if (ask.kind !== 'dialog' && answeredIds.get(id) === ask.identity) return none('ответ отправлен', { ask });
    // Окно тёзки сопоставлено по тому же заголовку: у вариантов смотрит метка
    // ответа на экране (ниже), а у диалога и готовой сверить нечем.
    if (ask.kind !== 'choices' && hasNamesake(r, rows)) return none(NAMESAKE, { ask });
    // Экран, поле и окно занятой сессии смотрит только нажатие.
    if (ask.kind === 'busy') return { ...none('агент работает', { ask }), notesOk: true, hwnd: r.windowId };
    // Бюджет опроса: кадр готовой экран не читает, только нажатие.
    if (ask.kind === 'review' && !press) return { base, kind: 'review', ask, hwnd: r.windowId, summary: found.summary ?? '' };
    // Тёзку строки не видно: два окна с одним заголовком индекс сводит к одной
    // сессии (`openSessionMap`, большее hwnd), и `windowId` может быть чужим.
    // Метки у готовой нет — перед печатью смотрим сами окна.
    const ambiguous = ask.kind === 'review' && press ? twinWindow(r.windowId, win.getTitle()) : null;
    if (ambiguous) return none(ambiguous, { ask });

    const { ctx, reason, detail } = await readScreen(win, r.windowId, found);
    if (!ctx) return none(reason, { ask, detail });

    if (ask.kind === 'choices' || ask.kind === 'review') {
      // Метка отличает окно сессии от окна тёзки. Ответ уехал за экран — годится,
      // если тёзки нет; обход окон — только в нажатии (бюджет опроса).
      const unmarked = ask.kind === 'choices' && !hasMark(ctx.raw, found.choices.marks, ctx.vendor);
      if (unmarked) {
        const twin = hasNamesake(r, rows) ? NAMESAKE : press ? twinWindow(r.windowId, win.getTitle()) : null;
        if (twin) return none(twin, { ask, ctx });
      }
      const box = boxReason(ctx);
      if (box) return none(box, { ask, ctx });
      if (ask.kind === 'review') return { base, kind: 'review', ask, ctx, hwnd: r.windowId, summary: found.summary ?? '' };
      const asked = readAsked(winMan.getClaudeWtConfig().progressDir, id, found.choices.id, found);
      return {
        base, kind: 'choices', ask, ctx, hwnd: r.windowId, unmarked,
        questions: questionsOf(found.choices, asked), ...(asked ? {} : { textMissing: true }),
        ...(asked?.message ? { message: asked.message } : {}),
      };
    }
    // Файл того же вызова: хук стирает его на tool-done, `question` сверяет readDialog.
    const file = readDialog(winMan.getClaudeWtConfig().progressDir, id, ask.question);
    // `toolUseId` — из файла хука (в state.json его нет): новый вызов с тем же вопросом — новая версия.
    const message = { ...(file?.message ? { message: file.message } : {}), ...(file?.toolUseId ? { toolUseId: file.toolUseId } : {}) };
    const dialog = dialogOptions(ctx.raw) ?? scrolledDialog(ctx.raw);
    if (!dialog) return none('на экране не видно этого ответа', { ask, ctx });
    if (dialog.multi) return none('диалог с несколькими ответами не поддерживается', { ask, ctx });
    if (dialog.typing) return none('курсор в поле ввода диалога', { ask, ctx });
    const answered = answeredDialog.get(id);
    // Новый вызов с тем же экраном (другой `toolUseId`) — не «ответ отправлен».
    if (answered && answered.sig === dialogSig(dialog) && answered.toolUseId === file?.toolUseId && now() - answered.at < REPLY_HOLD_MS) {
      return none('ответ отправлен', { ask, ctx });
    }
    const tab = file ? tabOnScreen(file.questions, dialog) : null;
    // Прокрученный список отвечается только по вкладке файла (ADR 0003).
    if (dialog.scrolled && tab === AMBIGUOUS) return none('неясно, какая вкладка диалога на экране', { ask, ctx });
    if (dialog.scrolled && !tab) return none('на экране не видно этого ответа', { ask, ctx });
    if (tab && tab !== AMBIGUOUS) {
      if (tab.multiSelect) return none('диалог с несколькими ответами не поддерживается', { ask, ctx });
      return {
        base, kind: 'dialog', ask, ctx, screen: dialog, ...message,
        dialog: { question: tab.question, options: tab.labels.map((text, i) => ({ n: i + 1, text })) },
      };
    }
    // Без файла или вкладка не узнана (экран «Review your answers», тёзки):
    // как раньше, с экрана. Хук держит текст первого вопроса AskUserQuestion,
    // пока вызов открыт; у следующих вкладок вопрос — только с экрана. Полный
    // текст из state.json — когда на экране он и стоит (длинный вопрос экран переносит).
    const shownQuestion = squash(dialog.body).includes(squash(ask.question)) ? ask.question : dialog.question;
    const options = answerOptions(dialog);
    if (!options.length) return none('на экране не видно этого ответа', { ask, ctx });
    return {
      base, kind: 'dialog', ask, ctx, screen: dialog, ...message,
      dialog: { question: shownQuestion, options },
    };
  }

  /**
   * Живой кадр или пункт истории вместо него (`historyOf`), с полями `entry` и
   * `history`; пунктов нет — `history: null`. Экран для пункта не читается.
   */
  function withHistory(rows, live, entry) {
    const { id } = live.base;
    const dir = winMan.getClaudeWtConfig().progressDir;
    const items = readAnswers(dir, id);
    if (!items.length) return { ...live, entry: 'live', history: null };
    const progress = readProgress(dir, id);
    const state = live.base.state || progress?.state || '';
    const r = rows.find((s) => s.id === id);
    const windowReason = live.windowFail ? (live.twin ? 'в окне другая сессия' : live.reason) : null;
    // Нажатие на кадр готовой или работающей: не появилось ли сообщение после него.
    const lastItem = items.at(-1).id;
    const view = historyOf(items, {
      entry,
      humanAt: humanAtOf(id, progress),
      live: {
        kind: live.kind, askKind: live.ask?.kind, state, text: live.text, at: live.base.at,
        choicesId: live.ask?.kind === 'choices' ? live.ask.choices.id : null,
        blocked: windowReason ?? (hasNamesake(r, rows) ? NAMESAKE : live.ask?.kind === 'busy' ? null : notReady(state)),
      },
    });
    // Снимок, из которого собран кадр, — для `offer`: повторное чтение могло бы отдать новое сообщение.
    const read = { newest: items.at(-1), humanAt: progress?.humanAt || 0 };
    if (!view.item) return { ...live, entry: 'live', history: view.history, lastItem, ...read };
    const vendor = live.ask?.vendor ?? vendorOf(r?.vendor ?? recordForSource(progress?.source)?.id).id;
    const turn = {
      source: live.ask?.source ?? (isTurnSource(progress?.source) ? progress.source : undefined),
      turnId: live.ask?.turnId ?? progress?.turnId,
      turnAt: live.ask?.turnAt ?? (progress?.turnAt || undefined),
    };
    return {
      ...itemSeen(live.base, view.item, r?.windowId, vendor, turn), entry: view.entry, history: view.history, ...read,
      ...(view.readOnly ? { readOnly: true, reason: view.reason } : {}),
    };
  }

  /** Кадр самозакрытой: живого нет, только история, отвечать некому. */
  function closedSeen(item, r, entry, rows) {
    const base = { id: item.id, name: (r?.label ?? r?.title) || String(item.name ?? ''), state: r?.agentState ?? '', at: item.at };
    const items = readAnswers(winMan.getClaudeWtConfig().progressDir, item.id);
    const view = closedHistory(items, entry);
    const closedUnread = closed.isUnread?.(item.id, rows) === true;
    const gone = { closed: true, ...(closedUnread ? { closedUnread: true } : {}), readOnly: true, reason: CLOSED };
    if (!view) return { base, kind: 'none', ...gone, entry: 'live', history: null };
    const vendor = vendorOf(r?.vendor ?? winMan.claudeWtDumpSession?.(item.id)?.vendor).id;
    return { ...itemSeen(base, view.item, undefined, vendor), ...gone, entry: view.entry, history: view.history, newest: items.at(-1) };
  }

  /**
   * Кадр закрытой сессии на последнем сообщении: Send поднимет её
   * (resume-answer.js) — без `readOnly` и `reason`, с `resumable`. `humanAt` и
   * `lastItem` — по ним нажатие узнаёт, что сообщение уже не то.
   */
  function offer(seen, live) {
    const { id } = seen.base;
    // За последним пунктом в ленте разве что страница `live` — это не сообщение.
    const latest = !seen.history || seen.history.next === null || seen.history.next === 'live';
    const gone = seen.closed || (live.windowFail && !live.twin && seen.reason === NO_WINDOW);
    const target = latest && gone ? resume?.target(id) : null;
    if (!target) return seen;
    const humanAt = seen.humanAt ?? (readProgress(winMan.getClaudeWtConfig().progressDir, id)?.humanAt || 0);
    // У самозакрытой страницы `live` нет: отвеченные вопросы отсекаются здесь.
    if (seen.closed && seen.kind === 'choices' && seen.item.at < humanAtOf(id, { humanAt })) return seen;
    const ask = { ...seen.ask, vendor: vendorOf(target.vendor).id };
    return {
      ...seen, ask, readOnly: undefined, reason: undefined, resumable: true, notesOk: true,
      // Ни окна, ни записи self-closed: имя есть только в дампе.
      base: { ...seen.base, name: seen.base.name || target.title || '' }, humanAt, lastItem: seen.newest?.id ?? null, lastAt: seen.newest?.at,
    };
  }

  /** Кадр, пока поднятая сессия не встала в окно (`resume.status`). */
  function waitSeen(id, r, item, reason) {
    const name = (r?.label ?? r?.title) || item?.name || winMan.claudeWtDumpSession?.(id)?.title || '';
    return { base: { id, name, state: '', at: 0 }, kind: 'none', reason, entry: 'live', history: null };
  }

  /** Кадр по контракту и запись версии: новая, только если содержимое сменилось. */
  function remember(key, seen, waiting, seq) {
    const body = {
      id: seen.base.id, name: seen.base.name, state: seen.base.state, kind: seen.kind,
      ...(seen.reason ? { reason: seen.reason } : {}),
      ...(seen.questions ? { questions: seen.questions } : {}),
      ...(seen.kind === 'review' ? { text: seen.text, textFrom: seen.textFrom } : {}),
      ...(seen.notesOk || ((seen.kind === 'choices' || seen.kind === 'review') && !seen.readOnly) ? { notesOk: true } : {}),
      ...(seen.readOnly ? { readOnly: true } : {}),
      ...(seen.closed ? { closed: true } : {}),
      ...(seen.closedUnread ? { closedUnread: true } : {}),
      ...(seen.resumable ? { resumable: true } : {}),
      ...(canCompact(seen) ? { compactOk: true } : {}),
      ...(seen.textMissing ? { textMissing: true } : {}),
      ...(seen.message ? { message: seen.message } : {}),
      ...(seen.dialog ? { dialog: seen.dialog } : {}),
    };
    // У готовой и у вопросов `state` не в счёт: `review` → `idle` по `attention` — тот же ответ, та же
    // версия. Пункт истории — тоже один из этих двух видов. `entry` и `history` не содержимое: `entry` уже в ключе.
    const keyed = seen.kind === 'review' || seen.kind === 'choices' ? { ...body, state: null } : body;
    const history = seen.history === undefined ? {}
      : seen.history ? { entry: seen.entry, history: seen.history } : { history: null };
    // У кадра работающей и закрытой пункт истории — единственное, что говорит о новом сообщении.
    const busyItem = seen.resumable ? `${seen.lastItem}:${seen.humanAt}`
      : seen.ask?.kind === 'busy' ? seen.lastItem ?? null : null;
    const content = JSON.stringify([
      keyed, seen.ask?.identity ?? null, seen.screen ? dialogSig(seen.screen) : null, seen.toolUseId ?? null, busyItem,
    ]);
    const known = versions.get(key);
    const { id, name, state, kind, ...rest } = body;
    const out = (version) => ({ version, id, name, state, at: seen.base.at, kind, ...rest, ...history, waiting });
    if (seq < (publishedSeq.get(key) ?? 0)) {
      // Пока эта сборка читала экран, записали более новую: её версию не
      // трогаем. Устаревший кадр получает версию, которую нажатие не примет.
      return out(known?.content === content ? known.version : randomId());
    }
    publishedSeq.delete(key);
    publishedSeq.set(key, seq);
    trim(publishedSeq);
    versions.delete(key);
    let entry = known;
    if (known?.content !== content) {
      const hash = createHash('sha256').update(`${key}\n${content}`).digest('hex').slice(0, 32);
      entry = { content, version: spent.has(hash) ? randomId() : hash };
    }
    entry.seen = seen;
    versions.set(key, entry);
    trim(versions);
    return out(entry.version);
  }

  async function frame(id, { fresh = false, includeSeen = false, hwnd, entry } = {}) {
    const seq = ++frameSeq;
    const { rows, heads, closed: gone } = readSessions({ fresh });
    const seen = new Map();
    const waiting = await waitingOf(rows, seen, includeSeen, heads, gone);
    const look = async (sid) => {
      if (fresh || !seen.has(sid)) seen.set(sid, await inspect(sid, rows, { fresh }));
      return seen.get(sid);
    };
    const show = async (sid) => {
      const item = closed.find(sid);
      const r = rows.find((s) => s.id === sid);
      const waits = resume?.status(sid, Boolean(r?.open));
      if (waits) return waitSeen(sid, r, item, waits);
      // Открытая снова — обычная живая сессия.
      if (item && !r?.open) return offer(closedSeen(item, r, id ? entry : undefined, rows));
      const live = withText(await look(sid));
      return offer(withHistory(rows, live, id ? entry : undefined), live);
    };
    // Окно хоткея пикера: его сессия идёт первой, если ей есть что отвечать или она работает.
    const front = !id && hwnd ? rows.find((s) => Number(s.windowId) === hwnd) : null;
    let shown = front ? await show(front.id) : null;
    const active = Boolean(shown) && (shown.kind !== 'none' || Boolean(shown.notesOk));
    if (!active) {
      const target = id || waiting[0]?.id;
      if (!target) {
        return remember('', { base: { id: null, name: '', state: '', at: 0 }, kind: 'none', reason: 'никто не ждёт' }, waiting, seq);
      }
      shown = await show(target);
    }
    const out = remember(versionKey(shown.base.id, shown.entry), shown, waiting, seq);
    // `active` — не содержимое кадра: тот же кадр по id не меняет версию.
    return active ? { ...out, active: true } : out;
  }

  /** Текст кадра `review` — из answer.json этого хода, иначе сводка state.json. Только у цели кадра. */
  function withText(seen) {
    if (seen.kind !== 'review') return seen;
    const text = readAnswer(winMan.getClaudeWtConfig().progressDir, seen.base.id, seen.ask.turnAt, seen.ask);
    return { ...seen, text: text ?? seen.summary, textFrom: text ? 'answer' : 'summary' };
  }

  /**
   * Пары `picks` есть в кадре — `{ text, label, option? }`, иначе `{ error }` для 400.
   * `text` печатается: `1a 2b`, пустая строка, `notes`. `label` — для лога, без текста `notes`.
   * Выбор с `auto: true` — `1a!`: Стас отметил, что такой вопрос агент должен был решить сам.
   */
  function pickedFrom(seen, picks, notes) {
    if (seen.kind === 'review' || seen.kind === 'none') {
      if (picks.length) return { error: `у ${seen.kind === 'review' ? 'готовой' : 'работающей'} сессии только notes` };
      return { text: closeAtPath(notes), label: `текст (${notes.length} симв.)` };
    }
    if (seen.kind === 'choices') {
      if (picks.some((p) => p.option !== undefined)) return { error: 'у вопросов с вариантами нужны {n, letter}' };
      const byN = new Map(seen.ask.choices.questions.map((q) => [q.n, q.options]));
      const ns = new Set();
      for (const { n, letter } of picks) {
        if (!byN.get(n)?.includes(letter)) return { error: `нет варианта ${n}${letter} в кадре` };
        if (ns.has(n)) return { error: `вопрос ${n} выбран дважды` };
        ns.add(n);
      }
      const line = [...picks].sort((a, b) => a.n - b.n)
        .map(({ n, letter, auto }) => `${n}${letter}${auto === true ? '!' : ''}`).join(' ');
      const label = JSON.stringify(line) + (notes ? ` + аннотации (${notes.length} симв.)` : '');
      return { text: closeAtPath([line, notes].filter(Boolean).join('\n\n')), label };
    }
    if (picks.length !== 1 || picks[0].option === undefined) return { error: 'у диалога нужен ровно один {option}' };
    const { option } = picks[0];
    if (!seen.dialog.options.some((o) => o.n === option)) return { error: `нет пункта ${option} в кадре` };
    return { option, text: String(option), label: String(option) };
  }

  /** Кадр в ответе нажатия: мимо кешей и с тем же `includeSeen`, что в запросе. */
  const after = (id, includeSeen, entry) => frame(id, { fresh: true, includeSeen, entry });
  const stale = async (id, includeSeen, entry) => ({ status: 409, body: { error: 'stale', frame: await after(id, includeSeen, entry) } });
  const refused = async (id, reason, includeSeen, entry) => ({
    status: 200, body: { result: 'refused', reason, frame: await after(id, includeSeen, entry) },
  });

  async function press(body) {
    // Пикер считает срок от начала нажатия: пересборка кадра в него входит.
    const deadline = now() + PRESS_BUDGET_MS;
    const bad = badPressBody(body, { kind: versions.get(versionKey(body?.id, body?.entry ?? 'live'))?.seen?.kind ?? null });
    if (bad) return { status: 400, body: { error: bad } };
    const { id, version, picks, entry = 'live' } = body;
    const includeSeen = body.includeSeen === true;
    const key = versionKey(id, entry);
    // Версию, которой служба не помнит (перезапуск), сверяем с кадром, собранным заново.
    let next = null;
    if (versions.get(key)?.version !== version && !spent.has(version)) next = await after(id, includeSeen, entry);
    // Читаем после `await`: пока собирался кадр, версию могло погасить другое нажатие.
    const known = versions.get(key);
    if (known?.version !== version) {
      const why = spent.has(version) ? 'уже использована' : 'устарела';
      if (!next || spent.has(next.version)) next = await after(id, includeSeen, entry);
      note(`${next.name} (${id}): ответ — отказ, версия кадра ${why}`, 'warn');
      return { status: 409, body: { error: 'stale', frame: next } };
    }
    const { seen } = known;
    if (body.compactFirst && !canCompact(seen)) return { status: 400, body: { error: 'compactFirst: кадр без compactOk' } };
    if (seen.closed && !seen.resumable) return refused(id, seen.reason, includeSeen, entry);
    if (seen.kind === 'none' && !seen.notesOk) return refused(id, seen.reason, includeSeen, entry);
    // Сырое поле: notes из одних невидимых у диалога — тоже 400.
    if (seen.kind === 'dialog' && body.notes) return { status: 400, body: { error: 'notes только у вопросов с вариантами' } };
    const notes = notesOf(body);
    const picked = body.compactFirst
      ? { text: '/compact', prompt: closeAtPath(notes), label: `/compact и текст (${notes.length} симв.)` }
      : pickedFrom(seen, picks, notes);
    if (picked.error) return { status: 400, body: { error: picked.error } };
    const command = !picks.length && SLASH_START.test(picked.text);
    if (command && !body.compactFirst && isStrictVendor(seen.ask?.vendor)) {
      // Произвольные `/` у строгих вендоров не поддержаны: разрешён только `compactFirst: true`.
      const error = `Replies starting with / are not supported for ${vendorOf(seen.ask.vendor).name} yet. Type it in the session window.`;
      return { status: 400, body: { error } };
    }
    // Мимо общего `busy`: подтверждения ждать до 25 с, другие сессии отвечаются.
    if (seen.resumable) return pressResume({ id, entry, includeSeen, version, seen, picked });
    if (busy) {
      note(`${seen.base.name} (${id}): ответ ${picked.label} — отказ, идёт другая отправка`, 'warn');
      return refused(id, 'идёт другая отправка', includeSeen, entry);
    }
    const ticket = isStrictVendor(seen.ask.vendor) ? replyGuard.start(id, guardTurnIdOf(seen.ask)) : null;
    if (isStrictVendor(seen.ask.vendor) && !ticket) return refused(id, 'ответ уже отправляется или отправлен', includeSeen, entry);
    // Синхронно, до первого `await`: версия сгорает, второе нажатие по ней — 409.
    versions.delete(key);
    spent.add(version);
    trim(spent);
    busy = true;
    let result;
    try {
      result = await type(id, seen, command ? { ...picked, text: picked.text.trimStart(), command } : picked, deadline);
    } finally {
      busy = false;
      replyGuard.finish(ticket, result?.result ?? 'unclear', true);
    }
    if (result.result === 'unclear' && isStrictVendor(seen.ask.vendor)) {
      uncertainIds.set(id, seen.ask.identity);
      trim(uncertainIds);
    }
    const level = result.result === 'sent' ? 'info' : result.result === 'unclear' ? 'error' : 'warn';
    const tail = result.reason ? `: ${result.reason}${result.detail ? ` (${result.detail})` : ''}` : result.queued ? ' (в очередь)' : '';
    note(`${seen.base.name} (${id}): ${seen.kind === 'dialog' ? 'пункт диалога' : 'ответ'} ${picked.label} — ${result.result}${tail}`, level);
    if (result.result === 'stale') return stale(id, includeSeen, entry);
    const out = {
      result: result.result, ...(result.reason ? { reason: result.reason } : {}), ...(result.queued ? { queued: true } : {}),
    };
    // Отправленный пункт закрыт: дальше — выбор по умолчанию.
    next = await after(id, includeSeen, result.result === 'sent' ? undefined : entry);
    // Ответил — значит видел: иначе «непросмотрено» хоткея ответов висело бы, пока окно не выйдет вперёд.
    // `dialog` — следующая вкладка AskUserQuestion, она ещё ждёт ответа.
    if (result.result === 'sent' && next.kind !== 'dialog') await markSeen(id);
    return { status: 200, body: { ...out, frame: next } };
  }

  /** Окно и сообщение всё те же — поднять сессию и отдать ей ответ; иначе `stale` или `refused`. */
  async function reopen(id, seen, text) {
    // Не `readRows`: пустой список при отказе чтения сошёл бы за «окна нет».
    let rows;
    try {
      rows = sessionsOrThrow({ openOnly: true, oneOff: true }).rows;
    } catch (e) {
      return { result: 'refused', reason: 'состояние сессии не прочитано', detail: e.message };
    }
    const live = await inspect(id, rows, { fresh: true });
    // Окно у сессии уже есть: открыли заново.
    if (!live.windowFail) return { result: 'stale' };
    if (live.twin) return { result: 'refused', reason: 'в окне другая сессия' };
    if (live.reason !== NO_WINDOW) return { result: 'refused', reason: live.reason };
    const last = readAnswers(winMan.getClaudeWtConfig().progressDir, id).at(-1)?.id ?? null;
    if (last !== seen.lastItem) return { result: 'stale' };
    return resume.send(id, text, { since: seen.humanAt });
  }

  /** Send на кадре `resumable`. */
  async function pressResume({ id, entry, includeSeen, version, seen, picked }) {
    // Как у обычного нажатия: версия сгорает до первого `await`.
    versions.delete(versionKey(id, entry));
    spent.add(version);
    trim(spent);
    const result = await reopen(id, seen, picked.text);
    const level = result.result === 'sent' ? 'info' : result.result === 'unclear' ? 'error' : 'warn';
    const tail = result.reason ? `: ${result.reason}${result.detail ? ` (${result.detail})` : ''}` : '';
    note(`${seen.base.name} (${id}): ответ ${picked.label} закрытой сессии — ${result.result}${tail}`, level);
    if (result.result === 'stale') return stale(id, includeSeen, entry);
    if (result.result === 'sent' && seen.lastAt !== undefined) {
      // Кеш чтения мог ещё не увидеть новый `humanAt`: отвеченное закрыто и так.
      // Только пункт, на который отвечали: за ожидание мог прийти новый.
      closedUpTo.set(id, seen.lastAt);
      trim(closedUpTo);
    }
    const next = await after(id, includeSeen, result.result === 'sent' ? undefined : entry);
    if (result.result === 'sent') await markSeen(id);
    // `detail` — только в лог.
    return { status: 200, body: { ...result, detail: undefined, frame: next } };
  }

  /** Пункт истории `entry` перед печатью, по свежим файлам: `null` — отвечать можно, иначе `stale` или `refused`. */
  function itemCheck(id, found, entry) {
    const busy = isBusy(found);
    const dir = winMan.getClaudeWtConfig().progressDir;
    const progress = readProgress(dir, id, { fresh: true });
    if (!progress) return { result: 'refused', reason: 'состояние сессии не прочитано' };
    const view = historyOf(readAnswers(dir, id), {
      entry,
      humanAt: humanAtOf(id, progress),
      live: {
        kind: 'none', choicesId: found.choices?.id ?? null, state: found.state,
        blocked: busy ? null : notReady(awaitsDialog(found) ? 'question' : found.state),
      },
    });
    if (view.item?.id !== entry || view.closed) return { result: 'stale' };
    if (!view.reason) return null;
    // Посреди хода на старые вопросы не отвечают вовсе: у агента есть новее.
    return busy && view.reason === NEWER ? { result: 'stale' } : { result: 'refused', reason: view.reason };
  }

  /**
   * То, на что отвечают, по свежему state.json: `{ busy }` — печатать можно
   * (`busy` — агент посреди хода, ответ встанет в его очередь), иначе `stale`
   * или `refused`.
   */
  function sameAsk(id, found, seen) {
    const busy = seen.kind !== 'dialog' && isBusy(found);
    // Посреди хода метки на экране не ищем: вопросы сверяет история.
    if (seen.item || (busy && seen.kind === 'choices')) {
      return itemCheck(id, found, seen.item?.id ?? seen.ask.choices.id) ?? { busy };
    }
    if (busy) {
      // Кадры готовой и работающей держит только история: `turnAt` посреди хода
      // двигают и доставка из очереди, и письмо другой сессии.
      const last = readAnswers(winMan.getClaudeWtConfig().progressDir, id).at(-1)?.id;
      return last === seen.lastItem ? { busy } : { result: 'stale' };
    }
    if (seen.ask.kind === 'busy') {
      return awaitsDialog(found) ? { result: 'refused', reason: STATE_REASONS.question } : { result: 'stale' };
    }
    if (askOf(found, { ready: true }).identity !== seen.ask.identity) return { result: 'stale' };
    // Сводку саму по себе не сверяем: на `attention` хук пересчитывает её, и
    // недописанный на stop ответ сменил бы её при том же тексте файла.
    if (seen.kind === 'review' && withText({ ...seen, summary: found.summary ?? '' }).text !== seen.text) return { result: 'stale' };
    return { busy };
  }

  /**
   * Окно, вопрос и поле ввода перед печатью без метки на экране — ответ на пункт
   * истории или в занятую сессию: `{ ctx, ask }` или результат отказа. Метки не
   * ищем: сообщение могло уйти с экрана.
   */
  async function inspectItem(id, rows, seen) {
    const refuse = (reason, detail) => ({ result: 'refused', reason, ...(detail ? { detail } : {}) });
    const r = rows.find((s) => s.id === id);
    const win = r?.windowId ? winMan.getWindowById(r.windowId) : null;
    if (!win) return refuse('окна нет');
    if (!isWeztermPath(win.path)) return refuse('не WezTerm');
    if (r.windowId !== seen.hwnd) return refuse('окно сессии сменилось');
    const found = winMan.claudeWtWindowChoices({ id: r.windowId, title: win.getTitle() }, { fresh: true });
    if (found?.sessionId !== id) return refuse(found ? 'в окне другая сессия' : 'окна нет');
    const same = sameAsk(id, found, seen);
    if (same.result) return same;
    const twin = hasNamesake(r, rows) ? NAMESAKE : twinWindow(r.windowId, win.getTitle());
    if (twin) return refuse(twin);
    const { ctx, reason, detail } = await readScreen(win, r.windowId, found);
    if (!ctx) return refuse(reason, detail);
    const box = boxReason(ctx);
    // `ask` — живой: напечатанное отвечает и на него.
    return box ? refuse(box) : { ctx, ask: same.busy ? seen.ask : askOf(found, { ready: true }) };
  }

  /** Живой кадр заново, мимо кешей: он же или результат отказа. */
  async function inspectLive(id, seen) {
    const rows = readRows({ fresh: true });
    const now1 = await inspect(id, rows, { fresh: true, press: true });
    if (now1.windowFail) return { result: 'refused', reason: now1.twin ? 'в окне другая сессия' : now1.reason };
    // Ход идёт или кадр снят во время хода.
    if (seen.ask.kind === 'busy' || (now1.ask?.kind === 'busy' && seen.kind !== 'dialog')) return inspectItem(id, rows, seen);
    if (now1.ask?.identity !== seen.ask.identity) return { result: 'stale' };
    if (now1.kind !== seen.kind) return { result: 'refused', reason: now1.reason, detail: now1.detail };
    // После проверки вида: отказ экрана несёт причину, а не 409 без `toolUseId`.
    if (now1.toolUseId !== seen.toolUseId) return { result: 'stale' };
    // Без метки (готовая, ответ за экраном) окно кадра и окно нажатия — одно hwnd (окно-тёзка на месте закрытого — нет).
    if ((seen.kind === 'review' || now1.unmarked) && now1.hwnd !== seen.hwnd) return { result: 'refused', reason: 'окно сессии сменилось' };
    if (isStrictVendor(seen.ask.vendor) && seen.ctx
      && ['hwnd', 'pid', 'pane', 'vendor'].some((key) => now1.ctx?.[key] !== seen.ctx[key])) {
      return { result: 'refused', reason: `адресат кадра ${vendorOf(seen.ask.vendor).name} сменился` };
    }
    return now1;
  }

  /** Проверить кадр заново и напечатать. `{ result: sent|refused|unclear|stale, reason?, detail?, queued? }`. */
  async function type(id, seen, picked, deadline) {
    const now1 = seen.item ? await inspectItem(id, readRows({ fresh: true }), seen) : await inspectLive(id, seen);
    if (now1.result) return now1;
    const { pid, pane } = now1.ctx;
    if (seen.kind === 'dialog') {
      // Прокрученный — целиком: видимый кусок и вкладка файла; целый — как раньше, и ещё с файлом.
      const sameScreen = seen.screen.scrolled
        ? Boolean(now1.screen?.scrolled) && dialogSig(now1.screen) === dialogSig(seen.screen)
        : sameDialog(now1.screen, dialogAction(seen.screen, picked.option));
      if (!sameScreen || JSON.stringify(now1.dialog) !== JSON.stringify(seen.dialog)) {
        return { result: 'refused', reason: 'на экране не тот диалог' };
      }
      // Пока читался экран, вопрос мог смениться: state.json ещё раз, и от
      // этой проверки до `send` — ни одного `await`.
      const live = recheck(id, now1.ctx, seen);
      if (live.result) return live;
      const sent = await settle(wezterm.send(pid, pane, picked.text, { paste: false }));
      if (!sent.ok) return unsent(sent);
      repliedAt.set(id, now());
      answeredDialog.set(id, { sig: dialogSig(now1.screen), toolUseId: now1.toolUseId, at: now() });
      trim(answeredDialog);
      if (!await dialogGone(pid, pane, now1.screen, dialogAction(now1.screen, picked.option))) {
        return { result: 'unclear', reason: 'неясно, выбран ли пункт: посмотрите на окно сессии' };
      }
      return { result: 'sent' };
    }
    // Варианты и готовая: окно и пустое поле проверены в `inspect`; вопрос — ещё раз по
    // state.json, и от этой проверки до `send` — ни одного `await`.
    const live = recheck(id, now1.ctx, seen);
    if (live.result) return live;
    const compact = picked.prompt !== undefined;
    // Посреди хода `/compact` встал бы в очередь: не печатаем вовсе.
    if (compact && live.busy) return { result: 'refused', reason: STATE_REASONS.active };
    const parts = picked.command ? COMMAND_HEAD.exec(picked.text) : null;
    const head = parts ? `${parts[1]} ` : '';
    const text = parts ? parts[2] : picked.text;
    if (head) {
      const typed = await settle(wezterm.send(pid, pane, head, { paste: false }));
      if (!typed.ok) return unsent(typed);
    }
    const sent = await settle(wezterm.send(pid, pane, text, { paste: true }));
    if (!sent.ok) {
      return head ? { result: 'unclear', reason: 'в поле ввода только имя команды: посмотрите на окно сессии', detail: sent.reason } : unsent(sent);
    }
    const landed = await textLanded(now1.ctx, text, deadline, head);
    if (!landed.ok) return { result: 'unclear', reason: isStrictVendor(now1.ctx.vendor)
      ? `ответ не подтверждён, Enter не нажат: ${landed.reason}` : 'ответ в поле ввода, Enter не нажат', detail: landed.reason };
    // За время ожидания мог прийти новый ответ: тогда Enter не жмём.
    const changed = recheck(id, now1.ctx, seen);
    if (changed.result || (compact && changed.busy)) {
      return { result: 'unclear', reason: 'ответ в поле ввода, Enter не нажат', detail: changed.reason ?? 'вопрос сменился' };
    }
    // Чтение экрана могло кончиться после срока: Enter тогда не жмём, ответ не успел бы к пикеру.
    if (now() >= deadline) return { result: 'unclear', reason: 'ответ в поле ввода, Enter не нажат', detail: 'срок нажатия вышел' };
    const enter = await settle(wezterm.send(pid, pane, '\r', { paste: false }));
    if (!enter.ok) return { result: 'unclear', reason: 'ответ в поле ввода, Enter мог не дойти', detail: enter.reason };
    // Enter ушёл: этот вопрос больше не печатается, даже если отправка не
    // подтвердится, — иначе вторая вставка легла бы поверх первой. Кроме команды:
    // локальная (`/context`, `/model`) хода не начинает, и пометка держала бы
    // «ответ отправлен» до следующего хода.
    repliedAt.set(id, now());
    const queued = changed.busy;
    // С кадра работающей отвечают не на вопросы: их отвеченными не считаем.
    const markAnswered = () => {
      if (seen.kind === 'none') return;
      // Готовая в очереди: следующий конец того же хода — уже новое сообщение.
      if (!(queued && seen.kind === 'review')) answeredIds.set(id, now1.ask.identity ?? seen.ask.identity);
      const lastItem = readAnswers(winMan.getClaudeWtConfig().progressDir, id).at(-1);
      if (lastItem) {
        closedUpTo.set(id, lastItem.at);
        trim(closedUpTo);
      }
      trim(answeredIds);
    };
    if (!picked.command) markAnswered();
    if (isStrictVendor(now1.ctx.vendor)) {
      strictAnsweredIds.set(id, seen.ask.identity);
      trim(strictAnsweredIds);
    }
    trim(repliedAt);
    const left = await textLeft(now1.ctx, deadline, queued);
    if (!left.ok) return { result: 'unclear', reason: 'Enter нажат, а поле ввода не опустело: посмотрите на окно сессии', detail: left.reason };
    if (!compact) return { result: 'sent', ...(queued ? { queued } : {}) };
    const second = await sendPrompt(id, now1.ctx, picked.prompt);
    if (second.result === 'sent') markAnswered();
    return second;
  }

  /** Вторая половина `compactFirst`. Поле ввода не смотрим: во время сжатия его может не быть. */
  async function sendPrompt(id, ctx, prompt) {
    const fail = (detail) => ({ result: 'unclear', reason: PROMPT_UNSENT, detail });
    const check = async () => {
      const before = sameWindow(id, ctx);
      if (before.result) return before.reason;
      if (!isStrictVendor(ctx.vendor)) return null;
      if (!await samePane(ctx)) return 'панель сессии сменилась';
      const after = sameWindow(id, ctx);
      return after.result ? after.reason : null;
    };
    const err1 = await check();
    if (err1) return fail(err1);
    const sent = await settle(wezterm.send(ctx.pid, ctx.pane, prompt, { paste: true }));
    if (!sent.ok) return fail(sent.reason);
    await sleep(PROMPT_ENTER_MS);
    const err2 = await check();
    if (err2) return fail(err2);
    const enter = await settle(wezterm.send(ctx.pid, ctx.pane, '\r', { paste: false }));
    return enter.ok ? { result: 'sent' } : fail(enter.reason);
  }

  /**
   * Окно и вопрос сессии прямо перед отправкой, синхронно, мимо кешей:
   * `{ busy }` — всё то же, иначе результат (`stale` или `refused`). У готовой ещё
   * текст ответа (answer.json, без него — сводка): ход без промпта человека
   * (`<task-notification>`) не двигает `turnAt`, а человек читал другой текст.
   */
  function recheck(id, ctx, seen) {
    const same = sameWindow(id, ctx);
    return same.result ? same : sameAsk(id, same.found, seen);
  }

  /** Окно, процесс, сессия и агент всё те же: `{ found }` или отказ. */
  function sameWindow(id, ctx) {
    const win = winMan.getWindowById(ctx.hwnd);
    if (!win || !isWeztermPath(win.path)) return { result: 'refused', reason: 'окна нет' };
    if (isStrictVendor(ctx.vendor) && win.processId !== ctx.pid) return { result: 'refused', reason: 'процесс окна сменился' };
    const found = winMan.claudeWtWindowChoices({ id: ctx.hwnd, title: win.getTitle() }, { fresh: true });
    if (found?.sessionId !== id) return { result: 'refused', reason: 'в окне другая сессия' };
    if (vendorOf(found.vendor).id !== ctx.vendor) return { result: 'refused', reason: 'агент в окне сменился' };
    return { found };
  }

  function unsent(sent) {
    if (!sent.unknown) return { result: 'refused', reason: 'WezTerm не запустился, ничего не отправлено', detail: sent.reason };
    return { result: 'unclear', reason: 'неясно, отправлено ли: посмотрите на поле ввода', detail: sent.reason };
  }

  async function samePane(ctx) {
    const list = await wezterm.list(ctx.pid);
    if (!list.ok) return false;
    const picked = pickPane(list.out, [ctx.title]);
    return !picked.error && picked.pane === ctx.pane;
  }

  /** Вставка легла в поле ввода (`landedAs` или `landedOpaque`), не дольше `WAIT_MS` и срока нажатия. */
  async function textLanded(ctx, text, deadline, head = '') {
    const until = Math.min(now() + WAIT_MS, deadline);
    const opaqueReason = () => (isStrictVendor(ctx.vendor)
      ? `поле ${vendorOf(ctx.vendor).name} не проверяется или вставка свёрнута` : 'на экране нет поля ввода');
    for (;;) {
      if (isStrictVendor(ctx.vendor) && !await samePane(ctx)) return { ok: false, reason: 'панель сессии сменилась' };
      const shown = await wezterm.getText(ctx.pid, ctx.pane);
      if (!shown.ok) return { ok: false, reason: shown.reason };
      const state = inputBoxState(shown.out, ctx.vendor);
      if (state === null) return { ok: false, reason: opaqueReason() };
      if (state.text !== null) {
        if (landedAs(state.text, text, ctx.vendor, head)) return { ok: true };
      } else if (!head && landedOpaque(state.visibleText, text, ctx.vendor)) {
        return { ok: true };
      }
      if (now() >= until) return { ok: false, reason: state.text === null ? opaqueReason() : 'в поле ввода не тот текст' };
      await sleep(WAIT_STEP_MS);
    }
  }

  /**
   * Опустело ли поле после Enter, не дольше `LEFT_WAIT_MS` и срока нажатия:
   * `{ ok, reason? }`. Поле пустое или его нет (агент уже открыл диалог) —
   * отправлено. Экран не прочитан, в поле текст (включая свёрнутую/прокрученную
   * вставку, когда `state !== null && state.text === null`, Claude Code вырезал
   * невидимое и ждёт второго Enter, или кто-то правит черновик) или срок вышел —
   * не подтверждено. В очередь (`queued`) поле остаётся на месте: пропало —
   * Enter мог уйти в диалог разрешения, не подтверждено.
   */
  async function textLeft(ctx, deadline, queued) {
    if (now() >= deadline) return { ok: false, reason: 'срок нажатия вышел до проверки' };
    const until = Math.min(now() + LEFT_WAIT_MS, deadline);
    for (;;) {
      if (isStrictVendor(ctx.vendor) && !await samePane(ctx)) return { ok: false, reason: 'панель сессии сменилась' };
      const shown = await wezterm.getText(ctx.pid, ctx.pane);
      if (!shown.ok) return { ok: false, reason: shown.reason };
      const state = inputBoxState(shown.out, ctx.vendor);
      if (state?.text === '' || (state === null && !queued && !isStrictVendor(ctx.vendor))) return { ok: true };
      if (now() >= until) return { ok: false, reason: state === null ? 'поле ввода пропало' : 'в поле ввода текст' };
      await sleep(WAIT_STEP_MS);
    }
  }

  /**
   * Ушёл ли отвеченный диалог с экрана за `DIALOG_WAIT_MS`: у прокрученного —
   * сменился видимый кусок. Экран не прочитан — неизвестно, `false`.
   */
  async function dialogGone(pid, pane, screen, action) {
    const sig = dialogSig(screen);
    const still = screen.scrolled
      ? (raw) => { const d = dialogOptions(raw) ?? scrolledDialog(raw); return Boolean(d?.scrolled) && dialogSig(d) === sig; }
      : (raw) => sameDialog(dialogOptions(raw), action);
    const startedAt = now();
    for (;;) {
      const shown = await wezterm.getText(pid, pane);
      if (!shown.ok) return false;
      if (!still(shown.out)) return true;
      if (now() - startedAt >= DIALOG_WAIT_MS) return false;
      await sleep(DIALOG_STEP_MS);
    }
  }

  return { frame, press, waiting };
}

export { createSessionAnswers, badPressBody, REPLY_HOLD_MS };
