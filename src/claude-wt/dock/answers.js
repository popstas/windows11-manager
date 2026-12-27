// src/claude-wt/dock/answers.js
/**
 * Кнопки ответов на вопросы агента: что показать на пяти клавишах и печать
 * ответа в терминал.
 *
 * Показывается вопрос из последнего ответа сессии активного окна WezTerm
 * (`choices` в state.json). Шаги: вопросы по очереди → Enter → пусто. Enter — на
 * клавише последнего ответа. Шаги живут в памяти и привязаны к `choices.id`:
 * новый ответ начинает с первого вопроса.
 *
 * Вопросов нет, а сессия в review или idle — клавиши показывают команды её
 * проекта и общие (`commands` из `claudeWtWindowChoices`). Нажатие вставляет
 * `<текст>\n` в позицию курсора и ничего не отправляет: перевод строки внутри
 * вставки Claude Code не отправляет (замер на nb 03.12), а `/команда` в первой
 * строке остаётся командой. Поле может быть непустым: команды набираются
 * подряд в один промпт (решение Стаса 03.12).
 *
 * Состояния верхнего ряда по приоритету (решение Стаса 03.12, спека
 * `2026-12-03-dock-context-design.md`): вопросы (`choices`) → диалог выбора
 * Claude Code → ошибка API (`continue`) → свободный вопрос (`да`, `делай сам`
 * и команды) → команды фазы (`start` у чистой сессии, иначе `done`) → пусто,
 * пока агент работает.
 * - Ответ с Enter (`reply`: `да`, `делай сам`, `continue`) печатается в пустое
 *   поле, а когда текст появится в поле — Enter. Один за раз: пока ответ в
 *   очереди или недавно ушёл (`REPLY_HOLD_MS`), второй не принимается.
 * - Пункт диалога (`dialog`) — цифра без вставки и без Enter: Claude Code
 *   выбирает пункт по цифре сразу (замер 03.12). Пункты читаются с экрана
 *   (`dialogOptions`) асинхронно, в кеш, только пока сессия активного окна
 *   ждёт человека; перед нажатием экран читается снова и сверяется.
 *
 * Нажатие принимается сразу, а печатается позже, по очереди. Поэтому шагов два:
 * подтверждённый (в памяти, растёт, только когда текст ушёл) и показанный —
 * после последнего нажатия в очереди. Не дошло одно нажатие — следующие не
 * печатаются, и доска возвращается к подтверждённому шагу.
 *
 * Модуль печатает в терминал и нажимает Enter, поэтому:
 * - нажатие принимается только по текущей версии, а она меняется сразу,
 *   синхронно с приёмом, — одна версия срабатывает один раз;
 * - в очереди нажатия только одного окна, сессии и ответа;
 * - запрос не несёт текста: он собирается здесь из проверенных `n` и буквы;
 * - решения принимаются по снимку, сделанному при приёме нажатия. Общее
 *   состояние во время ожиданий меняет опрос (`frame`);
 * - Enter сразу после ответов ждёт, пока все они появятся в поле ввода, и без
 *   них не уходит;
 * - последняя проверка срока и активного окна и `send` идут подряд, без `await`;
 * - неясная отправка не повторяется.
 *
 * Меню «ещё…» (`more`, этап 2): пять клавиш становятся пунктами
 * `terminal zed explorer codex pr` для одной сессии — активного окна или слота
 * доски (долгое нажатие). Сессия и пункты берутся один раз, при открытии;
 * пока меню открыто, кадр строится только из них, окна не читаются. Пункт
 * открывает окно (menu-open.js) и ничего не печатает в терминал. Нажатие
 * пункта, вторая «ещё» или `dockMenu.timeoutMs` без нажатий возвращают
 * главный экран. Каждое открытие и закрытие меняет версию, поэтому нажатие
 * по кадру до перехода — 409: ответ не попадёт в пункт меню, пункт — в ответ.
 * Пока меню открыто, средний ряд доски показывает группу его сессии
 * (`dock.setMenuSession`, nav-row.js); клавиша этого ряда поднимает окно и
 * закрывает меню (`leaveMenu`).
 *
 * Экран скиллов (решение Стаса 04.12): у сессии активного окна открыты
 * вопросы (`canAnswer`) или идёт ход (`active`, не диалог, `busy`) — «ещё»
 * вместо меню открывает её ряд «сделано» (`commands`): до отправки ответов
 * дописать команды, во время хода — набрать или поставить в очередь скилл.
 * Цикл «ещё» — ответы (ряд хода) → скиллы → ответы (ряд хода); меню при
 * открытых вопросах и во время хода не открывается, долгое нажатие слота —
 * по-прежнему меню. Кадр экрана — снимок при открытии и наружу отдаёт
 * `mode: 'menu'`: плагин подсвечивает «ещё», как при меню. Короткое нажатие
 * скилла вставляет его, как команду, без Enter, удержание — с Enter
 * (`submit`; во время хода Claude Code ставит промпт в очередь). Повторное
 * короткое нажатие того же скилла, пока поле кончается вставленной командой,
 * жмёт Enter вместо второй вставки (решение Стаса 06.12); любое
 * принятое нажатие, вторая «ещё» и `dockMenu.timeoutMs` возвращают прежний
 * ряд. Скилл при ответах (`amid`) проверяется по `choices.id` и своему месту
 * в `commands`, шаг ответов не сдвигает и дописывается в серию: Enter после
 * `1a → скилл` ждёт в поле оба. Скилл во время хода (`busy`) проверяется по
 * своему месту в `commands` и тому, что ход ещё идёт: ход кончился, пока экран
 * открыт, — отказ «агент закончил ход» (в конце хода могли прийти вопросы, и
 * вставка легла бы посреди серии ответов).
 *
 * Блок кода последнего ответа (этап 3, `codeBlock` из `claudeWtWindowChoices`):
 * у сделанной сессии и при свободном вопросе — клавиша `копир.` на месте
 * последнего выученного скилла (выученных в ряду нет — на клавише 5). Нажатие
 * кладёт блок в буфер обмена, в терминал ничего не печатается. Блоки поставил
 * ход `/sdd-compact` — вместо неё `compact →`: `/compact` с Enter и сразу текст
 * блока с Enter, не дожидаясь конца сжатия (промпт встаёт в очередь Claude
 * Code). Одним действием очереди: вторая половина идёт, пока сессия сжимается,
 * и проверки «пустое поле» её не касаются. Тот же блок второй раз не
 * отправляется (`compactSent`). Текст блока живёт только в памяти: в кадре —
 * его хэш.
 *
 * Удержание клавиши ответа (этап 3, `hold`): у вопросов с буквами (`option`)
 * ответ вставляется как при коротком нажатии, а когда он лёг в поле —
 * комбинация диктовки (`claudeWt.dockDictation`, умолчание Ctrl+Space), если
 * переднее окно всё ещё окно этой сессии (проверка и в PowerShell, прямо перед
 * нажатием). У команд (`command`: скиллы и закреплённые) удержание отправляет
 * команду: она вставляется в пустое поле и, когда легла, — Enter, как ответ с
 * Enter (`submit`, решение Стаса 04.12). У остальных клавиш удержание — обычное
 * нажатие.
 *
 * «Ждёт меня» (`goto`, этап 3): ряд был бы пуст — агент активного окна
 * работает или активное окно не сессия Claude, — и есть ждущая человека
 * сессия (`dock.waiting()`, снимок слотов в памяти). Клавиша 1 — `→ <имя>`,
 * нажатие поднимает окно этой сессии тем же путём, что нажатие слота. В
 * терминал ничего не печатается, очередь не нужна.
 *
 * Окно Answer пикера (ADR 0007, answer-window.js). Пока оно активно, верхний
 * ряд рисуется по присланному виду, а нажатие уходит в пикер по его каналу
 * (picker-pipe.js) с `boot` и `seq` нарисованного кадра, мимо очереди печати.
 * Клавиши 6 и 7 — вне Answer «список» и «Answer с числом», в Answer
 * «просмотрено»/«закрыть» и «следующая»/«предыдущая»; они работают и при
 * открытом меню. «…» в Answer при вопросах меняет ряд на ряд действий и
 * обратно, без вопросов открывает меню сессии из вида.
 *
 * Фонового опроса нет: окно читается, только когда плагин просит кнопки или
 * нажимает их и пока печатаются нажатия. Таймеров два: короткое ожидание
 * перед Enter и возврат из открытого меню.
 */
import { randomUUID, createHash } from 'node:crypto';
import { startLoopWatch } from '../../loop-watch.js';
import { canAnswer, validVendorTurn } from '../progress-helpers.js';
import { vendorOf, isStrictVendor, guardTurnIdOf } from '../vendors.js';
import { isWeztermPath } from '../taskbar-helpers.js';
import { pickPane, dialogOptions } from '../wezterm-screen.js';
import { inputBox, inputBoxState, sameInput, hasMark } from '../vendor-screen.js';
import {
  refusalOf, refuseIf, squash, settle, awaitsDialog, sameDialog, endsWithText,
} from './answer-checks.js';
import { createPressQueue } from './press-queue.js';
import { createReplyGuard } from './reply-guard.js';
import { keySvg } from './render-answers.js';
import { answerRow, tailRow, ACTION_ROW } from './answer-window.js';
import { menuItems, agentMenuItems, normalizeDockMenu } from './menu.js';
import { createMenuOpeners, findZed } from './menu-open.js';
import { oldestWaiting } from './waiting.js';
import { parseCombo } from './win-input.js';

const KEYS = [1, 2, 3, 4, 5];
// Две клавиши нижнего ряда (`tailRow`): отдельно от верхних — шаги ответов,
// команды и меню их не занимают.
const TAIL_KEYS = [6, 7];
// Как часто пересчитывать число на клавише Answer — такт значка трея пикера.
const UNREAD_EVERY_MS = 5000;

// Пауза, пока новый шаг только показан; нажатие в это время отбрасывается, а не
// откладывается. `option` и `enter` — что показано: дребезг не должен нажать
// Enter, а ошибку в ответе до него ещё видно. У пустых клавиш пауза как у
// Enter: следующий опрос может показать его. У команд паузы нет: разные
// клавиши жмут подряд (`log`, `close`, `brs`), а от дребезга защищает
// `COMMAND_REPEAT_MS`. `rollback` — после отката: иначе следующее нажатие
// серии ответило бы на прежний вопрос.
// Ответ с Enter и пункт диалога отправляют сразу — пауза как у Enter.
// `goto` — «Ждёт меня» на клавише 1, где только что были `1a`, `да` или пункт
// диалога: дребезг не должен переключить окно.
const PAUSE_MS = {
  option: 100, enter: 100, command: 0, reply: 100, dialog: 100, menu: 500, goto: 500, copy: 100, compact: 100,
  rollback: 1000, deck: 100,
};

// `compact →`: пауза между вставкой текста блока и Enter. Ждать текста в поле
// нельзя: сессия сжимается, а длинная вставка показывается заглушкой
// `[Pasted text …]`. Порядок байтов в pty сохраняется, пауза — запас на
// разбор вставки.
const PROMPT_ENTER_MS = 200;

// «Ждёт меня» не показывается столько после принятого нажатия: ответ ушёл,
// агент начал работу, и на клавише 1 вместо `1a`/`да` встал бы переход в
// чужое окно, пока палец ещё на ней.
const GOTO_AFTER_PRESS_MS = 1500;

// Состояния, в которых вместо пустых клавиш показываются команды, — те же, что
// у ответа (`canAnswer`): ход закончен.
const COMMAND_STATES = ['review', 'idle'];

// Повтор той же клавиши команды в той же сессии раньше этого срока после
// принятого нажатия — дребезг: отбрасывается. Позже повтор — Enter, если поле
// всё ещё кончается вставленной командой, иначе вставка (`lastPaste`).
const COMMAND_REPEAT_MS = 100;

// Ответ с Enter в той же сессии раньше этого срока после принятого — отказ:
// хук переводит сессию в active с задержкой (запись state.json, кеш SMB), и
// проверка перед печатью второго «да» ещё увидела бы review.
const REPLY_HOLD_MS = 3000;

// Ответы с Enter (решение Стаса 03.12). Это ответы, а не команды: печатаются в
// пустое поле и отправляются.
const REPLY = {
  yes: { label: 'да', text: 'да' },
  self: { label: 'делай сам', text: 'делай сам' },
  cont: { label: 'continue', text: 'continue' },
};

// Как часто перечитывать экран, пока у сессии активного окна открыт диалог.
// Плагин просит кадр раз в 2 с, так что чтение — не чаще одного на кадр.
const DIALOG_REREAD_MS = 1000;

// С какой длительности синхронный кусок печати продлевает паузу (см.
// `keepPause`). Более короткие в неё входят: обычная проверка сессии
// (23–46 мс) не должна удлинять паузу 100 мс между ответами.
const LONG_BLOCK_MS = 100;

// Срок от приёма нажатия до отправки: wezterm может зависнуть на секунды, и
// нажатия из очереди сработали бы, когда человек о них уже забыл.
const MAX_AGE_MS = 3000;

// `send-text` завершается раньше, чем терминал обработает текст. Поэтому Enter,
// принятый до `SERIES_MS` после последнего ответа, ждёт ответы в поле и
// перечитывает экран через `WAIT_STEP_MS`. После `WAIT_MS` новое ожидание не
// начинается, но последние пауза и чтение могут закончиться чуть позже.
const SERIES_MS = 500;
const WAIT_MS = 500;
const WAIT_STEP_MS = 50;

const MAX_SESSIONS = 100;

/** Нажатие отправляет поле Enter'ом: ответ, `compact →`, команда удержанием. */
const sendsEnter = (action) => action.kind === 'reply' || action.kind === 'compact' || Boolean(action.submit);

/** Забыть самую давнюю запись, если их больше `max`. Записи в порядке вставки. */
function trimOldest(map, max) {
  if (map.size > max) map.delete(map.keys().next().value);
}

/**
 * Что делают клавиши на этом шаге: первая в списке — клавиша 1, у пустой `null`
 * или ничего. `enterKey` — где показать Enter. До него шаг доходит только после
 * ответа, поэтому клавиша известна всегда, а 1 — на всякий случай.
 */
function actionsAt(choices, step, enterKey = 1) {
  const question = choices.questions[step];
  if (question) {
    return question.options.slice(0, KEYS.length).map((letter) => {
      const label = `${question.n}${letter}`;
      return { kind: 'option', label, text: `${label} `, paste: true };
    });
  }
  if (step === choices.questions.length) {
    const enter = { kind: 'enter', label: 'Enter', text: '\r', paste: false };
    return KEYS.map((key) => (key === enterKey ? enter : null));
  }
  return [];
}

/** Команды на клавишах: первые пять, вставка с переводом строки. Выученные помечены. */
const commandActions = (commands) => (commands ?? []).slice(0, KEYS.length)
  .map(({ label, text, learned }) => ({
    kind: 'command', label, text: `${text}\n`, paste: true, ...(learned ? { learned: true } : {}),
  }));

const hashOf = (text) => createHash('sha256').update(String(text)).digest('hex').slice(0, 16);

const copyAction = (block) => ({ kind: 'copy', label: 'копир.', block });

/**
 * Текст блока, годный для вставки промптом, или `null`. Переводы строк — `\n`.
 * Управляющие символы, кроме `\n` и `\t`, отбрасывают блок: `\x1b[201~` (конец
 * вставки) внутри текста модели вывел бы остаток из вставки в нажатия клавиш.
 */
function promptText(raw) {
  const text = String(raw ?? '').replace(/\r\n?/g, '\n').replace(/\s+$/, '');
  if (!text.trim()) return null;
  for (const ch of text) {
    const c = ch.codePointAt(0);
    if (ch !== '\n' && ch !== '\t' && (c < 0x20 || (c >= 0x7f && c <= 0x9f))) return null;
  }
  return text;
}

/**
 * Клавиша блока кода: `compact →` после `/sdd-compact` (если блок ещё не
 * отправлен так и годен для вставки), иначе `копир.`; блока нет — `null`.
 * `sent` — хэш блока, уже отправленного `compact →`. Чистая сессия клавишу не
 * прячет: у любого финального ответа с блоком она есть (требование head),
 * а блоки без ответа хук не оставляет — сжатие и новый промпт их стирают.
 */
function blockAction(found, sent) {
  if (!found.codeBlock) return null;
  const block = hashOf(found.codeBlock.text);
  if (found.afterSddCompact && sent !== block && promptText(found.codeBlock.text)) {
    // С переводом строки, как у клавиш команд: этот вид с Enter проверен на nb
    // (замер 03.12), и меню подсказок slash-команд Enter не перехватит.
    return { kind: 'compact', label: 'compact →', text: '/compact\n', paste: true, block };
  }
  return copyAction(block);
}

/**
 * Поставить клавишу блока в ряд: на место последнего выученного скилла;
 * выученных нет — на клавишу 5 (свободную или занятую). Решение исполнителя:
 * спека велит место выученного, а без него — последнее место ряда.
 */
function placeBlock(row, action) {
  const out = [...row];
  let at = -1;
  out.forEach((a, i) => { if (a?.learned) at = i; });
  if (at < 0) {
    while (out.length < KEYS.length) out.push(null);
    at = KEYS.length - 1;
  }
  out[at] = action;
  return out;
}

const replyAction = ({ label, text }) => ({ kind: 'reply', label, text, paste: true });

/**
 * Клавиши законченного хода без вопросов: ошибка API — только `continue`;
 * свободный вопрос — `да`, `делай сам`, за ними команды; иначе команды фазы.
 */
function idleActions(found, sent = null) {
  if (found.apiError) return [replyAction(REPLY.cont)];
  const commands = commandActions(found.commands);
  const row = found.freeQuestion
    ? [replyAction(REPLY.yes), replyAction(REPLY.self), ...commands].slice(0, KEYS.length)
    : commands;
  const block = blockAction(found, sent);
  return block ? placeBlock(row, block) : row;
}

/**
 * Ряд вопросов с буквами и блок кода: `копир.` на клавише 5, если она
 * свободна (вопрос с пятью вариантами и Enter на пятой её занимают). Только
 * копирование: `compact →` отправил бы ввод посреди ответа.
 */
function withCopy(actions, found) {
  if (!found.codeBlock || actions[KEYS.length - 1]) return actions;
  // У ответов выученных скиллов нет: `placeBlock` ставит клавишу на пятую.
  return placeBlock(actions, copyAction(hashOf(found.codeBlock.text)));
}

/** Ряд законченного хода без вопросов; ход не закончен или есть вопросы — пусто. */
const commandRow = (found, sent = null) => (
  COMMAND_STATES.includes(found?.state) && !found.choices ? idleActions(found, sent) : []);

/** Агент работает и не ждёт выбора в диалоге: «ещё» открывает экран скиллов во время хода. */
const busy = (found) => found?.state === 'active' && !awaitsDialog(found);

/**
 * Пункты диалога на клавишах: первые пять. Курсор на пункте со своим полем
 * ввода (`typing`) — пусто: цифра напечаталась бы в это поле.
 */
const dialogActions = (dialog) => (dialog.typing ? [] : dialog.options.slice(0, KEYS.length).map(({ n, text }) => ({
  kind: 'dialog', label: `${n} ${text}`, text: String(n), paste: false,
  question: dialog.question, body: dialog.body, option: text, options: dialog.options.map((o) => o.text).join('\n'),
})));

/** То же окно, сессия и ответ? Показанный шаг и очередь действуют только для них. */
const vendorIdentity = (found) => (isStrictVendor(found.vendor)
  ? { vendor: found.vendor, turnId: found.turnId ?? '', turnAt: found.turnAt ?? 0 } : {});
const vendorTurn = (found) => JSON.stringify([found.turnId ?? '', found.choices?.id ?? found.choicesId ?? '', found.turnAt ?? 0]);
const sameAnswer = (a, b) => a.hwnd === b.hwnd && a.sessionId === b.sessionId && a.choicesId === b.choicesId
  && a.vendor === b.vendor && a.turnId === b.turnId && a.turnAt === b.turnAt;

/**
 * Какой шаг ответов и где Enter после этого нажатия из очереди. Скилл,
 * вставленный при ответах (`amid`) или во время хода (`busy`), шаг не
 * сдвигает: он помнит шаг и клавишу Enter, показанные при его приёме.
 */
const shownAfter = (target) => (target.action.amid || target.action.busy
  ? { step: target.step, key: target.enterKey }
  : { step: target.step + 1, key: target.key });

const isSame = (a, b) => Boolean(a && b) && a.kind === b.kind && a.text === b.text && a.label === b.label
  && a.block === b.block;

/**
 * Дошёл ли текст, судя по полю ввода после неясной отправки. Команда — как
 * ответ: поле заканчивается ею (курсор обычно в конце набранного).
 */
function arrived(box, action) {
  // Поля у диалога нет: дошла ли цифра, по нему не узнать.
  if (box === null || action.kind === 'dialog') return false;
  return action.kind === 'enter' ? box === '' : endsWithText(box, action.text);
}

// Сколько результатов нажатий пунктов меню помнить для `result`.
const KEEP_MENU_RESULTS = 20;

function createAnswers({
  winMan, wezterm, log, now = Date.now, randomId = randomUUID, watchLoop = startLoopWatch,
  defer = setImmediate, sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  dock = null, openers = createMenuOpeners({ winMan }), findZedExe = findZed,
  setTimer = setTimeout, clearTimer = clearTimeout, focus = null, input = null,
  // Кадр сменился без запроса и без смены окна: дочитан экран диалога, меню
  // закрылось по сроку, откат. Будит долгий опрос (`answers-wait.js`), чтобы
  // плагин не ждал таймера сборки. Нажатие и «ещё» будит сам http-обработчик.
  onChange = () => {},
  replyGuard = createReplyGuard(),
  // Вид окна Answer (`createAnswerWindow`), канал пикера (`createPickerPipe`) и
  // число непрочитанных, как у значка его трея.
  answerWindow = null, picker = null, unread = () => 0,
}) {
  // sessionId → { choicesId, step, key }; дольше всех не активная — первая.
  // `key` — клавиша последнего напечатанного нажатия, на первом шаге её нет.
  const memory = new Map();
  const unclearTurns = new Map();
  const answeredTurns = new Map();
  const queue = createPressQueue({ run, onFail: rollback, defer });
  // Ответы, напечатанные подряд, пока очередь не опустела: { sessionId, choicesId, text, at }.
  let series = null;
  let current = null;
  let pausedUntil = -Infinity;
  let lastError = '';
  // Последнее принятое нажатие команды: { sessionId, key, at } — для дребезга.
  let lastCommandPress = null;
  // Что вставило последнее нажатие команды без Enter: { sessionId, text }.
  // Повтор того же скилла, пока поле кончается этой командой, жмёт Enter.
  let lastPaste = null;
  // Последний принятый ответ с Enter: { sessionId, choicesId, at }. `choicesId`
  // есть только у скилла, отправленного удержанием при ответах.
  let lastReplyPress = null;
  // Экран окна с диалогом: { hwnd, sessionId, gen, readAt, dialog }. Живёт,
  // пока активно то же окно, та же сессия и она ждёт человека.
  let screen = null;
  let screenGen = 0;
  let screenReading = false;
  let screenError = '';
  // Открытое меню «ещё…» — `{ kind: 'items', nonce, session, items, cfg, timer }`
  // или экран скиллов при ответах или во время хода — `{ kind: 'skills', nonce,
  // answer, actions, timer }`. Открыто одно из двух. `nonce` — в виде кадра:
  // повторно открытое меню той же сессии получает новую версию.
  let menu = null;
  let menuNonce = 0;
  // Версия нажатия пункта меню или «Ждёт меня» → обещание результата
  // (`sent | refused`): печати нет, очередь их не знает.
  const directResults = new Map();
  // `boot seq` вида Answer в последнем кадре, `null` — кадр не Answer.
  let shownDeck = null;
  // Вид, при котором «…» открыла ряд действий вместо вариантов.
  let actionsFor = null;
  let counted = { at: -Infinity, n: 0 };
  // Когда принято последнее нажатие, ушедшее в очередь (`GOTO_AFTER_PRESS_MS`).
  let lastAcceptedAt = -Infinity;
  // sessionId → хэш блока, принятого `compact →`: тот же блок второй раз не
  // отправляется, даже если хук вернёт его в state.json. Ставится при приёме,
  // снимается, если ничего не ушло (`refused`).
  const compactSent = new Map();
  const sentFor = (sessionId) => compactSent.get(sessionId) ?? null;
  // Синхронно: между этой проверкой и `send` не должно быть ни одного `await`.
  const refuseIfInactive = (hwnd) => refuseIf(winMan.getActiveWindowId() !== hwnd, 'активно другое окно');
  /** Ответ с Enter этой сессии ушёл или уходит, и срок `REPLY_HOLD_MS` не вышел. */
  const replyHeld = (sessionId) => lastReplyPress?.sessionId === sessionId && now() - lastReplyPress.at < REPLY_HOLD_MS;
  /** Нажатие не принято: 409 и кадр для него (`pressFrame`). */
  const stale = (version) => ({ status: 409, body: pressFrame(version) });

  /** Подтверждённый шаг сессии и его `key`. Новый `choices.id` начинает с первого вопроса. */
  function stepOf(sessionId, choices) {
    const known = memory.get(sessionId);
    // Удалить и вставить — активная сессия уходит в конец очереди на забывание.
    memory.delete(sessionId);
    const entry = choices && known?.choicesId !== choices.id ? { choicesId: choices.id, step: 0 } : known;
    if (entry) memory.set(sessionId, entry);
    trimOldest(memory, MAX_SESSIONS);
    return entry ?? { step: 0 };
  }

  /** Окно WezTerm и его сессия; у остальных окон сессию не ищем. */
  function readWindow(hwnd, opts) {
    const win = hwnd ? winMan.getWindowById(hwnd) : null;
    if (!win || !isWeztermPath(win.path)) return null;
    return {
      pid: win.processId,
      found: winMan.claudeWtWindowChoices({ id: hwnd, title: win.getTitle() }, opts),
    };
  }

  /** Забыть экран: следующий кадр с диалогом прочитает его заново. */
  function dropScreen() {
    screen = null;
  }

  /**
   * Прочитать экран окна с диалогом в кеш. Результат принимается, только если
   * кеш за это время не сбросили (`gen`): иначе вернулись бы пункты прошлого
   * диалога или чужого окна.
   */
  async function readDialog(entry, pid, title) {
    screenReading = true;
    let dialog = null;
    let error = '';
    try {
      const list = await wezterm.list(pid);
      if (!list.ok) throw new Error(list.reason);
      const picked = pickPane(list.out, [title]);
      if (picked.error) throw new Error(picked.error);
      const shown = await wezterm.getText(pid, picked.pane);
      if (!shown.ok) throw new Error(shown.reason);
      dialog = dialogOptions(shown.out);
    } catch (e) {
      error = e.message;
    } finally {
      screenReading = false;
    }
    if (error && error !== screenError) log(`streamdock: экран диалога не прочитан — ${error}`, 'warn');
    screenError = error;
    if (screen?.gen === entry.gen) {
      screen = { ...entry, readAt: now(), dialog };
      onChange();
    }
  }

  /** Диалог на экране окна из кеша; кеш старше `DIALOG_REREAD_MS` — перечитать в фоне. */
  function dialogOf(hwnd, pid, { sessionId, title }) {
    if (screen?.hwnd !== hwnd || screen.sessionId !== sessionId) {
      screen = { hwnd, sessionId, gen: ++screenGen, readAt: -Infinity, dialog: null };
    }
    if (!screenReading && now() - screen.readAt >= DIALOG_REREAD_MS) readDialog(screen, pid, title);
    return screen.dialog;
  }

  /**
   * Кадр «Ждёт меня»: самая давняя ждущая сессия, кроме сессии активного окна,
   * или `null`. Только из памяти: список ведёт снимок слотов доски.
   */
  function gotoView(base, sessionId) {
    if (!focus || !dock?.waiting) return null;
    if (queue.last() || now() - lastAcceptedAt < GOTO_AFTER_PRESS_MS) return null;
    const target = oldestWaiting(dock.waiting(), sessionId);
    if (!target) return null;
    return { ...base, mode: 'goto', actions: [{ kind: 'goto', label: `→ ${target.label}`, id: target.id }] };
  }

  const deckKey = ({ boot, seq }) => `${boot} ${seq}`;

  function unreadCount() {
    if (now() - counted.at >= UNREAD_EVERY_MS) {
      let { n } = counted;
      try {
        n = unread();
      } catch (e) {
        log(`streamdock: непрочитанные не посчитаны — ${e.message}`, 'warn');
      }
      counted = { at: now(), n };
    }
    return counted.n;
  }

  /**
   * Кадр Answer открылся, закрылся или сменил вид — пауза: дребезг не должен
   * попасть в то, что встало на клавишу (Enter на месте последнего ответа).
   */
  function noteDeck(deck) {
    const key = deck ? deckKey(deck) : null;
    if (!deck) actionsFor = null;
    if (key === shownDeck) return;
    const switched = (key === null) !== (shownDeck === null);
    shownDeck = key;
    pausedUntil = Math.max(pausedUntil, now() + (switched ? PAUSE_MS.menu : PAUSE_MS.deck));
  }

  function look(deck) {
    if (menu?.kind === 'items') {
      const actions = menu.items.map((item) => (item
        ? { kind: 'menu', label: item.label, item, ...(item.hold ? { holdIcon: 'term' } : {}) }
        : null));
      return { mode: 'menu', nonce: menu.nonce, sessionId: menu.session?.id ?? null, actions };
    }
    if (deck) {
      dropScreen();
      return actionsFor === deckKey(deck)
        ? { mode: 'answer-actions', actions: ACTION_ROW }
        : { mode: 'answer', actions: answerRow(deck) };
    }
    // Экран скиллов — снимок при открытии: окна не читаются. Пришёл новый
    // ответ или активно другое окно — нажатие отклонит проверка перед печатью.
    if (menu?.kind === 'skills') return { ...menu.answer, mode: 'skills', nonce: menu.nonce, actions: menu.actions };
    const hwnd = winMan.getActiveWindowId();
    const win = readWindow(hwnd);
    const found = win?.found;
    if (found && !validVendorTurn(found)) return { hwnd, actions: [] };
    const asks = awaitsDialog(found);
    if (!asks) dropScreen();
    // Активное окно — не сессия Claude: ряд пуст, кроме «Ждёт меня».
    if (!found) return gotoView({ hwnd }, null) ?? { hwnd, actions: [] };
    const { sessionId, state, choices } = found;
    const answer = { hwnd, sessionId, choicesId: choices?.id, ...vendorIdentity(found) };
    // `stepOf` нужен и при непустой очереди: он отмечает сессию активной и
    // сбрасывает шаг на новом ответе.
    const confirmed = stepOf(sessionId, choices);
    const last = queue.last();
    const { step, key } = last && sameAnswer(last, answer) ? shownAfter(last) : confirmed;
    const base = { ...answer, state, step };
    const shared = isStrictVendor(found.vendor) ? replyGuard.state(sessionId, guardTurnIdOf(found)) : null;
    if (shared === 'sent' || shared === 'unclear') return { ...base, actions: [] };
    if (isStrictVendor(found.vendor) && unclearTurns.get(sessionId) === vendorTurn(found)) return { ...base, actions: [] };
    if (isStrictVendor(found.vendor) && answeredTurns.get(sessionId) === vendorTurn(found)) return { ...base, actions: [] };
    // Ответ с Enter ушёл или уходит: агент вот-вот начнёт работу, а state.json
    // ещё говорит review. Клавиши пустые, пока срок не выйдет.
    const replied = replyHeld(sessionId);
    if (canAnswer(found)) {
      // Скилл с Enter отправил поле вместе с ответами: отвечать уже нечего.
      if (replied && lastReplyPress.choicesId === choices.id) return { ...base, actions: [] };
      return { ...base, actions: withCopy(actionsAt(choices, step, key), found) };
    }
    if (asks) {
      const dialog = dialogOf(hwnd, win.pid, found);
      return { ...base, mode: 'dialog', actions: dialog ? dialogActions(dialog) : [] };
    }
    const row = commandRow(found, sentFor(sessionId));
    if (row.length > 0 && !replied) return { ...base, mode: 'commands', actions: row };
    // Агент работает: ряд пуст, кроме «Ждёт меня».
    const goto = state === 'active' ? gotoView(base, sessionId) : null;
    return goto ?? { ...base, actions: [] };
  }

  /** Открыто меню сессии из Answer, а там уже другая (клавиша 7) или Answer не активен. */
  const leftAnswerMenu = (deck) => Boolean(menu?.answerId) && menu.answerId !== deck?.id;

  /** Действие на клавише 1–7 этого вида. */
  const actionOn = (view, key) => (TAIL_KEYS.includes(key)
    ? view?.tail?.[key - TAIL_KEYS[0]] : view?.actions[key - 1]);

  function frame() {
    let view;
    try {
      const deck = answerWindow?.active() ?? null;
      // Экран скиллов — для терминала: в Answer он не нужен.
      if (deck && menu?.kind === 'skills') closeMenu('открыт Answer');
      if (leftAnswerMenu(deck)) closeMenu('Answer закрыт или в нём другая сессия');
      noteDeck(deck);
      view = {
        ...look(deck),
        tail: tailRow(deck, deck ? 0 : unreadCount()),
        ...(deck ? { deck: { boot: deck.boot, seq: deck.seq } } : {}),
      };
      lastError = '';
    } catch (e) {
      if (e.message !== lastError) log(`streamdock: вопросы не прочитаны — ${e.message}`, 'error');
      lastError = e.message;
      view = { failed: true, actions: [], tail: [] };
    }
    const id = JSON.stringify(view);
    // Версия случайная, а не хэш вида: вернулись в прежнее окно — она новая, и
    // запоздавшее нажатие по старой картинке не сработает.
    if (current?.id !== id) {
      const keys = [...KEYS, ...TAIL_KEYS].map((key) => ({ key, svg: keySvg(actionOn(view, key)) }));
      current = { id, view, keys, version: randomId() };
    }
    // `mode` — только у меню и экрана скиллов: прежний плагин о нём не знает,
    // новый без него считает меню закрытым и не подсвечивает «ещё».
    const overlay = view.mode === 'menu' || view.mode === 'skills' || view.mode === 'answer-actions';
    return { version: current.version, keys: current.keys, ...(overlay ? { mode: 'menu' } : {}) };
  }

  /**
   * Поля сессии для пунктов меню: каталог, PR, вендор. Читается один раз, при
   * открытии. Только открытые сессии и разово (`oneOff`): полный список читал
   * бы состояние сотен закрытых по SMB и завёл бы им фоновый опрос. У
   * закрытой сессии (слот доски с `openOnly: false`) PR не найдётся — каталог
   * тогда берётся из окна.
   */
  function menuSession(id, fallbackCwd = '') {
    const res = winMan.claudeWtSessions({ openOnly: true, oneOff: true });
    const s = res?.ok ? res.sessions.find((x) => x.id === id) : null;
    return {
      id, cwd: s?.cwd || fallbackCwd || '', pr_url: s?.pr_url ?? '', vendor: s?.vendor ?? '',
      window: Boolean(focus && s?.open && s.windowId),
    };
  }

  /**
   * Переход меню: новая версия при следующем кадре и пауза, за которую
   * дребезг нажатия не попадёт в то, что встало на клавишу после перехода.
   */
  function menuChanged() {
    current = null;
    pausedUntil = Math.max(pausedUntil, now() + PAUSE_MS.menu);
    // Средний ряд доски на время меню — группа его сессии (nav-row.js).
    // Синхронно: плагин просит слоты сразу после ответа на `more` и после
    // кадра ответов с новым `mode`. Экран скиллов ряд не меняет.
    const session = menu?.kind === 'items' ? menu.session?.id ?? null : null;
    dock?.setMenuSession?.(session, menu?.nonce);
  }

  const menuConfig = () => winMan.getClaudeWtConfig?.()?.dockMenu ?? normalizeDockMenu();

  /** Открыть меню или экран скиллов вместо открытого: таймер возврата и новая версия. */
  function setMenu(fields, timeoutMs) {
    if (menu) clearTimer(menu.timer);
    const nonce = ++menuNonce;
    const timer = setTimer(() => {
      if (menu?.nonce !== nonce) return;
      closeMenu(`${Math.round(timeoutMs / 1000)} с без нажатий`);
      onChange();
    }, timeoutMs);
    timer?.unref?.();
    menu = { nonce, timer, ...fields };
    // Пункты диалога, прочитанные до меню, после него уже не те.
    dropScreen();
    menuChanged();
  }

  const MENU_CLOSED = { items: 'меню «ещё» закрыто', skills: 'экран скиллов закрыт' };

  function openMenu(session, extra = {}) {
    const cfg = menuConfig();
    const withZed = { ...cfg, zedExe: findZedExe(cfg) };
    setMenu({ kind: 'items', session, items: menuItems(session, withZed), cfg: withZed, ...extra }, cfg.timeoutMs);
    log(`streamdock: меню «ещё» открыто, сессия ${session?.id ?? 'нет'}`);
  }

  /**
   * Экран скиллов (решение Стаса 04.12): ряд «сделано» этой сессии
   * (`commands`) на месте клавиш ответов (`canAnswer`) или ряда хода (`busy`).
   * Скилл при ответах помечен `amid`: его проверка и место в серии ответов —
   * свои. Скилл во время хода помечен `busy`: `choices` у хода нет, он
   * привязан к окну и сессии снимка и проверяется тем, что ход ещё идёт.
   */
  function openSkills(hwnd, found) {
    const amid = canAnswer(found);
    const answer = { hwnd, sessionId: found.sessionId, choicesId: found.choices?.id, ...vendorIdentity(found) };
    const mark = amid ? { amid: true } : { busy: true };
    const actions = commandActions(found.commands).map((a) => ({ ...a, ...mark }));
    setMenu({ kind: 'skills', answer, actions }, menuConfig().timeoutMs);
    log(`streamdock: экран скиллов открыт${amid ? '' : ' во время хода'}, сессия ${found.sessionId}`);
  }

  function closeMenu(why) {
    if (!menu) return;
    const { kind } = menu;
    clearTimer(menu.timer);
    menu = null;
    menuChanged();
    log(`streamdock: ${MENU_CLOSED[kind]} — ${why}`);
  }

  /**
   * «Ещё…»: без `slot` — закрыть открытое меню или экран скиллов; иначе у
   * сессии активного окна, которая ждёт ответов (`canAnswer`) или работает
   * (`busy`: `active`, не диалог), открыть экран скиллов, у остальных — меню.
   * Со `slot` — долгое нажатие на слоте доски: меню для сессии этого слота в
   * снимке версии `version`, окна не переключаются; открытое меню или экран
   * скиллов заменяется. Снимок устарел — 409, ничего не открывается.
   */
  function more({ slot, version } = {}) {
    if (slot === undefined) {
      if (menu) {
        closeMenu('нажата «ещё»');
        return { status: 200, body: frame() };
      }
      const deck = answerWindow?.active();
      if (deck) {
        moreInAnswer(deck);
        return { status: 200, body: frame() };
      }
      const hwnd = winMan.getActiveWindowId();
      const found = readWindow(hwnd)?.found;
      if (canAnswer(found) || busy(found)) openSkills(hwnd, found);
      else openMenu(found?.sessionId ? menuSession(found.sessionId, found.cwd) : null);
      return { status: 200, body: frame() };
    }
    const hit = dock?.resolveAt(slot, version);
    if (!hit) return { status: 400, body: { error: 'Unknown slot' } };
    if (hit.stale) return { status: 409, body: frame() };
    openMenu(hit.id ? menuSession(hit.id) : null);
    return { status: 200, body: frame() };
  }

  /** «…» в Answer: ряд действий вместо вариантов и обратно; без вопросов — меню сессии. */
  function moreInAnswer(deck) {
    // Открыто поле ввода или экран пикера — менять ряд нечем.
    if (deck.field) return;
    if (deck.view === 'none') {
      openMenu(menuSession(deck.id), { answerId: deck.id });
      return;
    }
    actionsFor = actionsFor === deckKey(deck) ? null : deckKey(deck);
    current = null;
    pausedUntil = Math.max(pausedUntil, now() + PAUSE_MS.menu);
  }

  /** Нажатие в Answer или на клавишах 6 и 7: сообщение пикеру. Текстов в нём нет. */
  async function runDeck(deck, { do: what, arg }, pressed) {
    const message = what === 'list' || what === 'answers'
      ? { open: what }
      : { deck: { ...deck, do: what, ...(arg === undefined ? {} : { arg }) } };
    const res = (await picker?.send(message)) ?? { ok: false, reason: 'нет канала пикера' };
    if (res.ok) {
      log(`streamdock: Answer, ${what}${arg === undefined ? '' : ` ${arg}`} — пикер принял`);
      return { result: 'sent' };
    }
    log(`streamdock: Answer, ${what} — ${res.reason}`, 'warn');
    // Новая версия: плагин перерисует клавиши. Отказ мог прийти поздно, когда на
    // клавишах уже другой кадр, — его не трогаем.
    if (current?.version === pressed) current = null;
    onChange();
    return { result: 'refused', reason: res.reason };
  }

  function pressDeck(key, version, hold) {
    const view = current?.view;
    const action = actionOn(view, key);
    // Кадр мог отстать от окна: Answer потерял фокус или открылся, а опроса
    // ещё не было. `boot` и `seq` при этом прежние, и пикер такое бы принял.
    const live = answerWindow?.active();
    const moved = (live ? deckKey(live) : null) !== (view?.deck ? deckKey(view.deck) : null);
    if (!action || version !== current.version || now() < pausedUntil || moved) return stale(version);
    // Одна версия — одно нажатие.
    current = { ...current, version: randomId() };
    keepResult(version, runDeck(view.deck, (hold && action.hold) || action, current.version));
    return { status: 200, body: { ...pressFrame(version), queued: true } };
  }

  /** Пункт меню: открыть окно. Текст исключения — только в журнал. */
  async function runMenuItem(item, session, cfg) {
    const what = `меню «ещё», ${item.id} для сессии ${session?.id}`;
    try {
      const res = await openers[item.id](item, cfg);
      if (res?.ok) {
        log(`streamdock: ${what}: ${res.action ?? 'открыто'}`);
        return { result: 'sent' };
      }
      log(`streamdock: ${what} не открылся — ${res?.reason ?? 'нет ответа'}`, 'warn');
      return { result: 'refused', reason: res?.reason ?? 'не открылось' };
    } catch (e) {
      log(`streamdock: ${what} сорвался — ${e.message}`, 'error');
      return { result: 'refused', reason: 'не открылось' };
    }
  }

  /**
   * Нажата клавиша ряда группы на доске (`claude-dock-press`, кадр `nav`):
   * окно поднимается там, меню закрывается здесь — обычный возврат. Нажатие
   * пришло через роутер, а не через `answers/*`, и долгий опрос кнопок
   * будится отсюда. Экран скиллов этим не закрывается: ряда группы при нём нет.
   */
  function leaveMenu(why) {
    if (menu?.kind !== 'items') return;
    closeMenu(why);
    onChange();
  }

  /**
   * Нажатие пункта по версии меню: меню закрывается, окно открывается в фоне.
   * `agent` не открывает ничего — на клавиши встаёт второй уровень с агентами
   * (всегда, даже с одним пунктом) и своим сроком возврата.
   */
  function pressMenu(key, version, hold) {
    const action = KEYS.includes(key) ? current.view.actions[key - 1] : null;
    if (!action || version !== current.version || now() < pausedUntil || leftAnswerMenu(answerWindow?.active())) {
      return stale(version);
    }
    const { session, cfg } = menu;
    let { item } = action;
    if (item.id === 'show') {
      if (hold && item.hold) {
        item = item.hold;
      } else {
        closeMenu('нажат пункт show');
        keepResult(version, runFocus(item.target, 'меню «ещё», show'));
        return { status: 200, body: { ...frame(), queued: true } };
      }
    }
    if (item.id === 'agent') {
      setMenu({ kind: 'items', session, items: agentMenuItems(session), cfg, answerId: menu.answerId }, cfg.timeoutMs);
      log(`streamdock: меню «ещё», второй уровень «агент», сессия ${session?.id ?? 'нет'}`);
      return { status: 200, body: frame() };
    }
    closeMenu(`нажат пункт ${item.id}`);
    keepResult(version, runMenuItem(item, session, cfg));
    return { status: 200, body: { ...frame(), queued: true } };
  }

  function keepResult(version, promise) {
    directResults.set(version, promise);
    trimOldest(directResults, KEEP_MENU_RESULTS);
  }

  /**
   * `копир.`: блок в буфер обмена. Файл перечитывается мимо кеша: в буфер
   * уходит тот блок, что был на клавише (хэш), а не пришедший после.
   */
  async function runCopy({ hwnd, sessionId }, action) {
    const what = `копир., сессия ${sessionId}`;
    try {
      const found = readWindow(hwnd, { fresh: true })?.found;
      refuseIf(found?.sessionId !== sessionId, 'в окне другая сессия');
      refuseIf(!found.codeBlock || hashOf(found.codeBlock.text) !== action.block, 'блок кода изменился');
      refuseIf(!input?.copy, 'буфер обмена недоступен');
      const res = await input.copy(found.codeBlock.text);
      if (res?.ok) {
        log(`streamdock: ${what}: блок ${found.codeBlock.text.length} знаков в буфере`);
        return { result: 'sent' };
      }
      log(`streamdock: ${what}: буфер не записан — ${res?.reason ?? 'нет ответа'}`, 'warn');
      return { result: 'refused', reason: 'буфер обмена не записан' };
    } catch (e) {
      const { reason, tail } = refusalOf(e);
      log(`streamdock: ${what}: отказ — ${reason}${tail}`, 'warn');
      return { result: 'refused', reason };
    }
  }

  /** Поднять окно сессии («Ждёт меня», `show`). Текст исключения — только в журнал. */
  async function runFocus(id, what) {
    try {
      const res = await focus(id);
      if (res?.ok) {
        log(`streamdock: ${what} — поднята сессия ${id}${res.foreground === false ? ' (окно не вышло вперёд)' : ''}`);
        return { result: 'sent' };
      }
      log(`streamdock: ${what} — сессия ${id} не поднята — ${res?.reason ?? 'нет ответа'}`, 'warn');
      return { result: 'refused', reason: 'окно сессии не поднялось' };
    } catch (e) {
      log(`streamdock: ${what} — сессия ${id} сорвалась — ${e.message}`, 'error');
      return { result: 'refused', reason: 'окно сессии не поднялось' };
    }
  }

  /**
   * Нажатие не дошло, очередь уже пуста: вернуться к подтверждённому шагу.
   *
   * Сброс `current` меняет версию, даже если вид остался прежним (активно другое
   * окно): нажатие по кадру, отданному до отката, не сработает.
   */
  function rollback() {
    current = null;
    lastPaste = null;
    try {
      frame();
    } finally {
      pausedUntil = now() + PAUSE_MS.rollback;
    }
    onChange();
  }

  /**
   * Выполнить синхронный кусок печати: проверку сессии или запуск вызова
   * wezterm. Ожидание конца вызова сюда не входит: служба тогда свободна.
   *
   * Пока служба занята, новое нажатие ждёт в сокете и обрабатывается после
   * этой работы. Проверка читает `V:` и может подвиснуть. Пауза бы за это время
   * кончилась, и случайное второе нажатие отправило бы Enter. Поэтому долгий
   * кусок, начавшийся во время паузы, сдвигает её конец на всё своё время, даже
   * если бросил исключение.
   *
   * Результат возвращается как есть, и `await` здесь быть не должно: через эту
   * функцию проходит и `send`, сразу после проверки активного окна.
   */
  function keepPause(work) {
    const startedAt = now();
    try {
      return work();
    } finally {
      const spent = now() - startedAt;
      if (startedAt < pausedUntil && spent >= LONG_BLOCK_MS) pausedUntil += spent;
    }
  }

  /** Всё то же, что при приёме нажатия? Читает state.json мимо кеша. */
  function checkSession(target) {
    const { hwnd, sessionId, choicesId, step, key, action } = target;
    refuseIfInactive(hwnd);
    const win = readWindow(hwnd, { fresh: true });
    refuseIf(!win, 'окно закрыто или это не WezTerm');
    const { pid, found } = win;
    refuseIf(!found, 'состояние сессии не прочитано');
    const agent = vendorOf(found.vendor);
    refuseIf(!agent.inputBox, `агент ${agent.name} не поддерживается`);
    refuseIf(!validVendorTurn(found), `данные хода ${agent.name} не согласованы`);
    refuseIf(found.sessionId !== sessionId, 'в окне другая сессия');
    refuseIf(agent.id !== vendorOf(target.vendor).id, 'агент в окне сменился');
    if (isStrictVendor(target.vendor)) {
      refuseIf(vendorTurn(found) !== vendorTurn(target), 'пришёл новый ответ');
      refuseIf(unclearTurns.get(sessionId) === vendorTurn(target), 'предыдущая отправка неясна: проверьте поле');
      refuseIf(answeredTurns.get(sessionId) === vendorTurn(target), 'ответ уже отправлен');
    }
    const ok = (extra) => ({ pid, title: found.title, vendor: agent.id, marks: null, ...extra });
    const refuseIfSkillChanged = () => refuseIf(
      !isSame(commandActions(found.commands)[key - 1], action), 'список скиллов изменился');
    if (action.kind === 'dialog') {
      // Пункт сверяется с экраном (`checkScreen`), здесь — что сессия всё ещё ждёт.
      refuseIf(!awaitsDialog(found), 'агент не ждёт выбора в диалоге');
      refuseIf(!agent.dialog, `диалог ${agent.name} не поддерживается`);
      return ok();
    }
    if (action.busy) {
      // Скилл во время хода: `choices` у хода нет, сверять ответ не с чем.
      // Диалог (разрешение — `question`, AskUserQuestion) — первым: ход ещё
      // идёт. Ход кончился — отказ: в конце хода могли прийти вопросы, и
      // вставка легла бы посреди серии ответов. На клавише тот же скилл.
      refuseIf(awaitsDialog(found), 'агент ждёт выбора в диалоге');
      refuseIf(found.state !== 'active', 'агент закончил ход');
      refuseIfSkillChanged();
      return ok();
    }
    refuseIf(found.choices?.id !== choicesId, 'пришёл новый ответ');
    if (action.amid) {
      // Скилл при ответах: агент всё ещё ждёт ответов, на клавише тот же скилл.
      refuseIf(!canAnswer(found), 'агент не ждёт ответа');
      refuseIfSkillChanged();
      return ok({ marks: isStrictVendor(found.vendor) ? found.choices.marks : null });
    }
    if (action.kind === 'command' || action.kind === 'reply' || action.kind === 'compact') {
      // Своя отметка `compact →` поставлена при приёме: ряд сверяется без неё.
      const sent = action.kind === 'compact' ? null : sentFor(sessionId);
      const row = commandRow(found, sent);
      refuseIf(row.length === 0, action.kind === 'command' ? 'агент не ждёт команды' : 'агент не ждёт ответа');
      refuseIf(!isSame(row[key - 1], action), 'список команд изменился');
      // Меток нет: у сессии без вопросов сверять на экране нечего.
      if (action.kind !== 'compact') return ok();
      const prompt = promptText(found.codeBlock?.text);
      refuseIf(!prompt || hashOf(found.codeBlock.text) !== action.block, 'блок кода изменился');
      return ok({ prompt });
    }
    refuseIf(!canAnswer(found), 'агент не ждёт ответа');
    // Место Enter проверено при приёме, здесь важно только, что шаг — всё ещё он.
    refuseIf(!isSame(actionsAt(found.choices, step, key)[key - 1], action), 'вопрос изменился');
    return ok({ marks: found.choices.marks });
  }

  /**
   * Проверить экран. Возвращает `false`, если в поле ещё нет всех ответов
   * (`awaited`) и их надо подождать. Тогда и пустое поле — не отказ.
   */
  function checkScreen(raw, marks, action, awaited, vendor = 'claude') {
    if (action.kind === 'dialog') {
      refuseIf(!sameDialog(dialogOptions(raw), action), 'на экране не тот диалог');
      return true;
    }
    const state = inputBoxState(raw, vendor);
    refuseIf(state === null, 'на экране нет поля ввода');
    // Скилл при ответах: сами ответы должны быть на экране.
    if (action.amid && marks) refuseIf(!hasMark(raw, marks, vendor), 'на экране не видно этого ответа');
    // Ответ с Enter отправит всё поле, поэтому только в пустое.
    if (sendsEnter(action)) {
      refuseIf(state.text !== '', 'поле ввода не пустое');
      return true;
    }
    // Команда вставляется в любое поле, лишь бы оно было: диалог разрешения
    // поля не показывает.
    if (action.kind === 'command') return true;
    refuseIf(action.kind === 'enter' && awaited === null && state.text === '', 'поле ввода пустое');
    refuseIf(!hasMark(raw, marks, vendor), 'на экране не видно этого ответа');
    return awaited === null || endsWithText(state.visibleText, awaited);
  }

  const inSeries = ({ sessionId, choicesId }) => (
    series?.sessionId === sessionId && series.choicesId === choicesId);

  /**
   * Ответы, без которых это нажатие отправлять нельзя, или `null`. Они есть
   * только у Enter, нажатого вместе с ответами или сразу после них. Позже
   * человек мог поправить поле, и сверять его уже не с чем.
   */
  function awaitedText(target) {
    if (target.action.kind !== 'enter' || !inSeries(target)) return null;
    // Одного времени мало: если часы перевели назад, Enter из очереди выглядит
    // принятым намного позже ответов.
    return !target.first || target.acceptedAt - series.at < SERIES_MS ? series.text : null;
  }

  /**
   * Текст ушёл. Шаг сдвигается только у ответа, на который нажимали: опрос во
   * время печати мог уже увидеть новый, и он начинается с первого вопроса.
   *
   * Серия запоминает, когда отправка подтвердилась, а не когда началась: до
   * этого момента текста в поле могло не быть.
   */
  function advance(target) {
    const { sessionId, choicesId, step, key, action, first } = target;
    // Скилл при ответах шага не сдвигает, но ложится в поле между ответами:
    // Enter после него ждёт и его текст.
    const typed = action.kind === 'option' || action.amid;
    if (!typed && action.kind !== 'enter') return;
    const known = memory.get(sessionId);
    if (!action.amid && (!known || (known.choicesId === choicesId && known.step === step))) {
      memory.set(sessionId, { choicesId, step: step + 1, key });
    }
    if (typed) {
      const before = !first && inSeries(target) ? series.text : '';
      series = { sessionId, choicesId, text: before + action.text, at: now() };
    }
  }

  /** Запомнить вставку команды без Enter: повтор того же скилла жмёт Enter. */
  function rememberPaste({ sessionId, action }) {
    lastPaste = action.kind === 'command' && !action.submit ? { sessionId, text: action.text } : null;
  }

  /**
   * Повтор скилла: то же нажатие, что прошлая вставка, и поле на экране всё ещё
   * кончается её текстом (с учётом перевода строки вставки)? Тогда вместо второй
   * вставки жмётся Enter. Поле изменилось — обычная вставка. Остальные проверки
   * (окно, сессия, панель, поле ввода) идут как у вставки.
   */
  function repeatsPaste({ sessionId, action, vendor = 'claude' }, screen) {
    if (action.kind !== 'command' || action.submit) return false;
    if (lastPaste?.sessionId !== sessionId || lastPaste.text !== action.text) return false;
    const state = screen.ok ? inputBoxState(screen.out, vendor) : null;
    return state !== null && endsWithText(state.visibleText, action.text);
  }

  /** Full strict-vendor (Codex/agy) input plus the same single pane. Unknown or
   * collapsed/scrolled input never proves either a paste or its departure after Enter. */
  async function verifyVendorInput(target, pid, pane, checked, expected, marks = false, departure = false) {
    const vendor = checked.vendor;
    const label = vendorOf(vendor).name;
    const until = Math.min(now() + WAIT_MS, target.acceptedAt + MAX_AGE_MS);
    for (;;) {
      refuseIf(now() > until, 'срок проверки поля вышел');
      const list = await keepPause(() => wezterm.list(pid));
      refuseIf(!list.ok, 'список панелей WezTerm не прочитан');
      const picked = pickPane(list.out, [checked.title]);
      refuseIf(picked.error || picked.pane !== pane, 'панель сессии сменилась');
      const shown = await keepPause(() => wezterm.getText(pid, pane));
      refuseIf(!shown.ok, 'экран не прочитан');
      const box = inputBox(shown.out, vendor);
      refuseIf(box === null, `поле ${label} не проверяется или вставка свёрнута`);
      refuseIf(marks && checked.marks && !hasMark(shown.out, checked.marks, vendor), 'на экране не видно этого ответа');
      refuseIfInactive(target.hwnd);
      if (departure) {
        // UserPromptSubmit / PreInvocation changes or removes state.json. Resolve the window
        // through the session index, without requiring an idle hook after Enter.
        const win = winMan.getWindowById(target.hwnd);
        refuseIf(!win || !isWeztermPath(win.path) || win.processId !== pid, 'окно сессии сменилось');
        const [mapped] = winMan.claudeWtWindowSessions([{ id: target.hwnd, title: win.getTitle() }]);
        refuseIf(mapped?.sessionId !== target.sessionId || mapped.vendor !== vendor, 'в окне другая сессия');
      } else {
        const live = readWindow(target.hwnd, { fresh: true });
        refuseIf(live?.pid !== pid || live.found?.sessionId !== target.sessionId, 'окно сессии сменилось');
      }
      if (sameInput(box, expected, vendor)) return;
      refuseIf(now() >= until, 'в поле ввода не тот текст');
      await sleep(WAIT_STEP_MS);
    }
  }

  /** Проверить и отправить одно нажатие. Возвращает его результат. */
  async function type(target, loop) {
    const { hwnd, action, acceptedAt } = target;
    const dialogText = () => `пункт ${action.text} ${JSON.stringify(action.option)} диалога ${JSON.stringify(action.question)}`
      + ` (${JSON.stringify(String(action.body ?? '').replace(/\n/g, ' / ').slice(0, 200))})`;
    // Какой пункт какого диалога — для разбора, если нажмётся не то.
    const shown = action.kind === 'enter' ? 'Enter'
      : action.kind === 'dialog' ? dialogText() : JSON.stringify(action.text);
    const what = action.submit ? 'команда с Enter'
      : { command: 'команда', reply: 'ответ с Enter', dialog: 'диалог', compact: 'compact →' }[action.kind] ?? 'ответ';
    const times = [`queue ${now() - acceptedAt} мс`];
    const note = (text, level) => {
      // `loop` — задержка цикла событий: по ней видно, медленный `wezterm cli`
      // или сама служба была занята.
      const spent = [...times, `loop ${loop.maxMs()} мс`].join(', ');
      log(`streamdock: ${what}, сессия ${target.sessionId}, клавиша ${target.key}, ${shown}: ${text} (${spent})`, level);
    };
    const took = (name, startedAt) => times.push(`${name} ${now() - startedAt} мс`);
    const timed = async (name, start) => {
      const startedAt = now();
      try {
        return await keepPause(start);
      } finally {
        took(name, startedAt);
      }
    };
    const check = () => {
      const startedAt = now();
      try {
        return keepPause(() => checkSession(target));
      } finally {
        took('check', startedAt);
      }
    };

    let pid;
    let pane;
    let sending;
    let prompt = null;
    let checked;
    // Повтор скилла, пока поле кончается его вставкой: Enter вместо второй вставки.
    let repeatEnter = false;
    try {
      checked = check();
      pid = checked.pid;
      prompt = checked.prompt ?? null;
      const list = await timed('list', () => wezterm.list(pid));
      refuseIf(!list.ok, 'список панелей WezTerm не прочитан', list.reason);
      const picked = pickPane(list.out, [checked.title]);
      refuseIf(picked.error, 'в окне не та панель или их несколько', picked.error);
      pane = picked.pane;
      const readScreen = () => wezterm.getText(pid, pane);
      const awaited = awaitedText(target);
      const isReady = (screen) => {
        refuseIf(!screen.ok, 'экран не прочитан', screen.reason);
        return checkScreen(screen.out, checked.marks, action, awaited, checked.vendor);
      };
      const screen = await timed('get-text', readScreen);
      const readAt = now();
      repeatEnter = repeatsPaste(target, screen);
      const waited = !isReady(screen);
      if (waited) {
        try {
          do {
            refuseIf(now() - readAt >= WAIT_MS, 'в поле ввода не все ответы');
            await sleep(WAIT_STEP_MS);
          } while (!isReady(await keepPause(readScreen)));
        } finally {
          took('wait', readAt);
        }
      }
      // За время ожидания мог прийти новый ответ, а агент — начать работу.
      if (waited || isStrictVendor(checked.vendor)) {
        const live = check();
        refuseIf(live.pid !== pid, 'процесс окна сменился');
      }
      note('отправляю');
      // Пока читался экран, мог выйти срок, а активным стать другое окно. Между
      // этими проверками и отправкой не должно быть ни одного `await`. После
      // ожидания это же верно, начиная с повторного `check`.
      refuseIf(now() - acceptedAt > MAX_AGE_MS, 'нажатие ждало слишком долго');
      refuseIfInactive(hwnd);
      if (repeatEnter) note('повтор скилла: поле кончается им, жму Enter вместо вставки');
      if (repeatEnter || action.kind === 'enter') target.submitted = true;
      sending = repeatEnter
        ? timed('send', () => wezterm.send(pid, pane, '\r', { paste: false }))
        : timed('send', () => wezterm.send(pid, pane, action.text, { paste: action.paste }));
    } catch (e) {
      const { reason, tail } = refusalOf(e);
      note(`отказ — ${reason}${tail}`, 'warn');
      return { result: 'refused', reason };
    }

    // Отправка началась: отсюда исключение — уже не отказ, текст мог уйти.
    const sent = await settle(sending);
    if (isStrictVendor(target.vendor) && !sent.ok && sent.unknown) {
      note(`неясно, отправлено ли — ${sent.reason}`, 'error');
      return { result: 'unclear', reason: 'неясно, отправлено ли: посмотрите на поле ввода' };
    }
    if (repeatEnter) {
      lastPaste = null;
      if (sent.ok) {
        note('отправлено с Enter');
        return { result: 'sent' };
      }
      note(`Enter ${sent.unknown ? 'неясно, ушёл ли' : 'не ушёл'} — ${sent.reason}`, 'error');
      return sent.unknown
        ? { result: 'unclear', reason: 'Enter неясен: посмотрите на поле ввода' }
        : { result: 'refused', reason: 'WezTerm не запустился, ничего не отправлено' };
    }
    // Цифра могла выбрать пункт: экран прошлого диалога больше не показывать.
    if (action.kind === 'dialog') dropScreen();
    if (sent.ok && sendsEnter(action)) {
      lastPaste = null;
      return sendEnter(target, pid, pane, { note, timed, check, prompt });
    }
    if (sent.ok) {
      advance(target);
      rememberPaste(target);
      note('отправлено');
      if (target.dictate) await dictate(target, pid, pane, note);
      return { result: 'sent' };
    }
    if (!sent.unknown) {
      note(`не отправлено — ${sent.reason}`, 'warn');
      return { result: 'refused', reason: 'WezTerm не запустился, ничего не отправлено' };
    }

    // Текст мог уйти: сами не повторяем, один раз смотрим на поле.
    let box = null;
    try {
      const screen = await timed('get-text', () => wezterm.getText(pid, pane));
      if (screen.ok) box = inputBox(screen.out, vendorOf(target.vendor).id);
    } catch (e) {
      note(`поле не прочитано — ${e.message}`, 'warn');
    }
    if (arrived(box, action)) {
      advance(target);
      rememberPaste(target);
      note(`отправлено, видно по полю — ${sent.reason}`, 'warn');
      return { result: 'sent' };
    }
    // Дальше решает человек, он видит поле. Пауза отката не даст двойному
    // нажатию напечатать ответ второй раз.
    note(`неясно, отправлено ли, — ${sent.reason}`, 'error');
    return { result: 'unclear', reason: 'неясно, отправлено ли: посмотрите на поле ввода' };
  }

  /**
   * Вторая половина ответа с Enter: текст уже ушёл. Ждём его в поле (не
   * дольше `WAIT_MS`), перепроверяем сессию и окно и жмём Enter. Не вышло —
   * текст остаётся в поле, решает человек: результат `unclear`.
   */
  async function sendEnter(target, pid, pane, { note, timed, check, prompt = null }) {
    const { hwnd, action } = target;
    let sending;
    let checked;
    try {
      const startedAt = now();
      if (isStrictVendor(target.vendor)) {
        checked = check();
        await verifyVendorInput(target, pid, pane, checked, action.text, Boolean(action.amid));
      } else for (;;) {
        const shown = await keepPause(() => wezterm.getText(pid, pane));
        refuseIf(!shown.ok, 'экран не прочитан', shown.reason);
        const box = inputBox(shown.out, vendorOf(target.vendor).id);
        refuseIf(box === null, 'на экране нет поля ввода');
        if (squash(box) === squash(action.text)) break;
        refuseIf(now() - startedAt >= WAIT_MS, 'в поле ввода не тот текст');
        await sleep(WAIT_STEP_MS);
      }
      check();
      refuseIfInactive(hwnd);
      refuseIf(isStrictVendor(target.vendor) && now() - target.acceptedAt > MAX_AGE_MS, 'нажатие ждало слишком долго');
      target.submitted = true;
      sending = timed('send', () => wezterm.send(pid, pane, '\r', { paste: false }));
    } catch (e) {
      const { reason, tail } = refusalOf(e);
      note(`текст в поле, Enter не нажат — ${reason}${tail}`, 'warn');
      return { result: 'unclear', reason: 'ответ напечатан, Enter не нажат: посмотрите на поле ввода' };
    }
    const sent = await settle(sending);
    if (sent.ok && action.kind === 'compact') return sendPrompt(target, pid, pane, prompt, { note, timed });
    if (sent.ok) {
      if (isStrictVendor(target.vendor)) {
        try {
          await verifyVendorInput(target, pid, pane, checked, '', false, true);
        } catch {
          note('Enter нажат, уход текста не подтверждён', 'error');
          return { result: 'unclear', reason: 'Enter нажат, уход текста не подтверждён' };
        }
      }
      note('отправлено с Enter');
      return { result: 'sent' };
    }
    note(`текст в поле, Enter ${sent.unknown ? 'неясно, ушёл ли' : 'не ушёл'} — ${sent.reason}`, 'error');
    return { result: 'unclear', reason: 'ответ напечатан, Enter неясен: посмотрите на поле ввода' };
  }

  /**
   * Перечитывать поле ввода, пока `done(box)` не скажет «да», не дольше
   * `WAIT_MS`. Экран не прочитан — поля нет (`box` — `null`).
   */
  async function waitBox(pid, pane, done, timeoutReason, vendor = 'claude', read = inputBox) {
    const startedAt = now();
    for (;;) {
      const shown = await keepPause(() => wezterm.getText(pid, pane));
      if (done(shown.ok ? read(shown.out, vendor) : null)) return;
      refuseIf(now() - startedAt >= WAIT_MS, timeoutReason);
      await sleep(WAIT_STEP_MS);
    }
  }

  /**
   * Вторая половина `compact →`: `/compact` ушёл, сессия сжимается. Текст
   * блока вставкой и Enter, без проверок поля и состояния: промпт встаёт в
   * очередь Claude Code. Проверяется только, что окно то же. Не ушло — блок
   * кладётся в буфер обмена, чтобы его не потерять.
   */
  async function sendPrompt(target, pid, pane, prompt, { note, timed }) {
    const { hwnd } = target;
    const size = `блок ${prompt.length} знаков`;
    let stage = 'вставка';
    try {
      // `/compact` должен уйти: иначе вставка допишется к нему, и блок уйдёт
      // аргументом сжатия. Поле с `/compact` — отказ; пустое поле или экран
      // без поля (идёт сжатие) — дальше.
      await waitBox(pid, pane, (box) => box === null || squash(box) !== squash(target.action.text), '/compact остался в поле', target.vendor);
      refuseIfInactive(hwnd);
      const pasted = await timed('send', () => wezterm.send(pid, pane, prompt, { paste: true }));
      refuseIf(!pasted.ok, pasted.unknown ? 'неясно, ушла ли вставка' : 'вставка не ушла', pasted.reason);
      stage = 'Enter';
      await sleep(PROMPT_ENTER_MS);
      refuseIfInactive(hwnd);
      const entered = await timed('send', () => wezterm.send(pid, pane, '\r', { paste: false }));
      refuseIf(!entered.ok, entered.unknown ? 'неясно, ушёл ли Enter' : 'Enter не ушёл', entered.reason);
    } catch (e) {
      const { reason, tail } = refusalOf(e, 'отправка сорвалась');
      let saved = false;
      try {
        saved = Boolean((await input?.copy?.(prompt))?.ok);
      } catch {
        saved = false;
      }
      note(`/compact ушёл, промпт (${size}) — ${stage}: ${reason}${tail}`
        + `${saved ? ', блок в буфере обмена' : ''}`, 'error');
      return {
        result: 'unclear',
        reason: saved ? '/compact нажат, промпт нет: блок в буфере обмена' : '/compact нажат, промпт нет: посмотрите на поле ввода',
      };
    }
    note(`отправлено: /compact и промпт (${size})`);
    return { result: 'sent' };
  }

  /**
   * Диктовка после ответа, вставленного удержанием: ждём ответ в поле (не
   * дольше `WAIT_MS`), проверяем окно и сессию и жмём комбинацию. Ответ уже
   * ушёл, поэтому неудача здесь — только запись в журнале: результат нажатия
   * остаётся `sent`.
   */
  async function dictate(target, pid, pane, note) {
    const { hwnd, sessionId, action } = target;
    const raw = winMan.getClaudeWtConfig?.()?.dockDictation ?? 'ctrl+space';
    const combo = parseCombo(raw);
    if (!combo) {
      note(raw ? `диктовка не включена — непонятная комбинация ${JSON.stringify(raw)}` : 'диктовка выключена в конфиге', 'warn');
      return;
    }
    try {
      await waitBox(
        pid,
        pane,
        (state) => state !== null && endsWithText(state.visibleText, action.text),
        'ответа не видно в поле',
        target.vendor,
        inputBoxState,
      );
      refuseIfInactive(hwnd);
      refuseIf(readWindow(hwnd)?.found?.sessionId !== sessionId, 'в окне другая сессия');
      refuseIf(!input?.sendKeys, 'нажатие клавиш недоступно');
      const res = await input.sendKeys(combo, hwnd);
      refuseIf(!res?.ok, res?.foreground === false ? 'активно другое окно' : 'комбинация не нажата', res?.reason);
      note(`диктовка: ${raw} нажата`);
    } catch (e) {
      const { reason, tail } = refusalOf(e);
      note(`диктовка не включена — ${reason}${tail}`, 'warn');
    }
  }

  /** Печать нажатия из очереди. Её исключение очередь считает неясной отправкой. */
  async function run(target) {
    const loop = watchLoop();
    let ticket;
    let outcome;
    try {
      // У агента без поля ввода ключа сторожа нет: отказ с причиной даст
      // `checkSession`, а не «уже отправляется».
      if (isStrictVendor(target.vendor) && vendorOf(target.vendor).inputBox) {
        ticket = replyGuard.start(target.sessionId, guardTurnIdOf(target));
        if (!ticket) return { result: 'refused', reason: 'ответ уже отправляется или отправлен' };
      }
      outcome = await type(target, loop);
      if (isStrictVendor(target.vendor) && outcome.result === 'sent' && target.submitted === true) {
        answeredTurns.set(target.sessionId, vendorTurn(target));
        trimOldest(answeredTurns, MAX_SESSIONS);
      }
      if (isStrictVendor(target.vendor) && outcome.result === 'unclear') {
        unclearTurns.set(target.sessionId, vendorTurn(target));
        trimOldest(unclearTurns, MAX_SESSIONS);
      }
      // Ответ не ушёл — клавиши не должны стоять пустыми весь `REPLY_HOLD_MS`.
      const { kind, block } = target.action;
      if (sendsEnter(target.action) && outcome.result === 'refused') lastReplyPress = null;
      // Вставка не подтверждена — повтор скилла не должен жать Enter вслепую.
      if (outcome.result !== 'sent' && lastPaste?.sessionId === target.sessionId) lastPaste = null;
      // `compact →` не ушёл вовсе — клавиша возвращается.
      if (kind === 'compact' && outcome.result === 'refused' && compactSent.get(target.sessionId) === block) {
        compactSent.delete(target.sessionId);
      }
      return outcome;
    } catch (e) {
      if (isStrictVendor(target.vendor)) {
        unclearTurns.set(target.sessionId, vendorTurn(target));
        trimOldest(unclearTurns, MAX_SESSIONS);
      }
      // Текст исключения очередь наружу не отдаёт, а откат должен быть виден в логе.
      log(`streamdock: печать сорвалась, сессия ${target.sessionId} — ${e.message}`, 'error');
      throw e;
    } finally {
      replyGuard.finish(ticket, outcome?.result ?? 'unclear', target.submitted === true);
      loop.stop();
    }
  }

  /** Шаг ответов и место Enter, которые показаны сейчас: после очереди или подтверждённые. */
  function shownAt(answer, last) {
    if (last && sameAnswer(last, answer)) return shownAfter(last);
    const known = memory.get(answer.sessionId);
    return known?.choicesId === answer.choicesId ? known : { step: 0 };
  }

  /**
   * Шаг кадра всё ещё тот, что должен быть показан? После `sent` кадр не
   * перестраивается. Если ту же сессию показали в другом окне, пока ответ
   * отправлялся, её кадр остался на уже отвеченном вопросе.
   *
   * Память только читается. Нет записи об этом ответе — шаг неизвестен.
   */
  function isStepCurrent(view, last) {
    // У команд шага нет: серия разных команд встаёт в очередь, если она того же
    // окна и сессии. Пункт диалога — только при пустой очереди: следующий
    // пункт будет виден, когда экран перечитают после цифры.
    if (view.mode === 'dialog' || view.mode === 'goto') return !last;
    if (view.mode === 'commands' || view.mode === 'skills') return !last || sameAnswer(last, view);
    if (last) return sameAnswer(last, view) && view.step === shownAfter(last).step;
    const known = memory.get(view.sessionId);
    return known?.choicesId === view.choicesId && known?.step === view.step;
  }

  /**
   * Кадр для ответа на нажатие по `version`, принятое или нет. Версия в ответе
   * другая — человек увидит новый кадр, и начинается пауза. Иначе двойное
   * нажатие по отставшему кадру нажало бы Enter, который показал сам отказ.
   * Версия прежняя — пауза не меняется: раннее нажатие её не продлевает.
   *
   * Отсчёт — от готового кадра: он читает `V:`, тот может подвиснуть, и пауза
   * кончилась бы раньше, чем человек увидит новый шаг. Кадра нет — неизвестно,
   * что покажет следующий, возможно Enter, поэтому пауза самая долгая.
   * Уже идущую паузу новая не укорачивает.
   */
  function pressFrame(version) {
    let pause = PAUSE_MS.rollback;
    try {
      const shown = frame();
      if (shown.version === version) pause = 0;
      else if (!current.view.failed) pause = PAUSE_MS[current.view.actions.find(Boolean)?.kind ?? 'enter'];
      return shown;
    } finally {
      if (pause > 0) pausedUntil = Math.max(pausedUntil, now() + pause);
    }
  }

  /**
   * Нажатие. Приём, смена версии и новый кадр — синхронно; печать начнётся,
   * когда ответ уже уйдёт.
   *
   * Версия сверяется с отданной, а вид перед этим не пересчитывается: человек
   * нажал то, что видел, и смену окна ловит проверка перед печатью. Шаг она не
   * сверяет с подтверждённым, поэтому он сверяется здесь, без чтения с диска.
   */
  async function press(key, version, { hold = false } = {}) {
    // Пока меню открыто, на клавишах его пункты: ответ и команда по своей
    // версии сюда не попадут — версия у кадра меню другая.
    const mode = current?.view.mode;
    if (TAIL_KEYS.includes(key) || mode === 'answer' || mode === 'answer-actions') return pressDeck(key, version, hold);
    if (mode === 'menu') return pressMenu(key, version, hold);
    const action = KEYS.includes(key) ? current?.view.actions[key - 1] : undefined;
    const last = queue.last();
    if (!action || version !== current.version || now() < pausedUntil || !isStepCurrent(current.view, last)) {
      return stale(version);
    }
    if (action.kind === 'goto' || action.kind === 'copy') {
      // Одна версия — одно нажатие: второе по тому же кадру — 409.
      const view = current.view;
      current = { ...current, version: randomId() };
      keepResult(version, action.kind === 'goto' ? runFocus(action.id, '«ждёт меня»') : runCopy(view, action));
      return { status: 200, body: { ...pressFrame(version), queued: true } };
    }
    const { hwnd, sessionId, choicesId } = current.view;
    // Скилл при ответах помнит шаг ответов, показанный сейчас: после него
    // ряд ответов вернётся на тот же шаг. Скилл во время хода — подтверждённый
    // шаг, как у ряда хода: пока он в очереди, кадр хода не меняется.
    const { step, key: enterKey } = action.amid ? shownAt(current.view, last)
      : action.busy ? memory.get(sessionId) ?? { step: 0 } : current.view;
    // Удержание команды — отправка с Enter. Копия: действие из кадра остаётся
    // прежним, иначе и короткие нажатия по нему ушли бы с Enter.
    const sentAction = hold && action.kind === 'command' ? { ...action, submit: true } : action;
    if (action.kind === 'command') {
      const bounce = lastCommandPress?.sessionId === sessionId && lastCommandPress.key === key
        && now() - lastCommandPress.at < COMMAND_REPEAT_MS;
      if (bounce) return stale(version);
      lastCommandPress = { sessionId, key, at: now() };
    }
    if (sendsEnter(sentAction)) {
      // Ответ отправляет поле целиком: ни после команд в очереди, ни вторым подряд.
      if (last || replyHeld(sessionId)) return stale(version);
      if (action.kind === 'compact' && sentFor(sessionId) === action.block) return stale(version);
      lastReplyPress = { sessionId, at: now(), ...(action.amid ? { choicesId } : {}) };
      if (action.kind === 'compact') {
        compactSent.delete(sessionId);
        compactSent.set(sessionId, action.block);
        trimOldest(compactSent, MAX_SESSIONS);
      }
    }
    if (action.kind === 'dialog') dropScreen();
    const target = {
      hwnd, sessionId, choicesId, step, key, action: sentAction, acceptedAt: now(), first: !last,
      ...vendorIdentity(current.view),
      ...(action.amid || action.busy ? { enterKey } : {}),
    };
    // Диктовка — только у ответа на вопрос с буквами (спека c).
    if (hold && action.kind === 'option') target.dictate = true;
    current = { ...current, version: randomId() };
    lastAcceptedAt = now();
    queue.add(version, target);
    // Нажатый скилл возвращает ответы или ряд хода: кадр в ответе — уже он.
    if (action.amid || action.busy) closeMenu(`нажат скилл ${action.label}`);
    return { status: 200, body: { ...pressFrame(version), queued: true } };
  }

  /** Результат нажатия по версии, с которой оно пришло. Ждёт конца печати. */
  async function result(version) {
    const direct = directResults.get(version);
    if (direct) return { status: 200, body: await direct };
    const outcome = await queue.result(version);
    return outcome ? { status: 200, body: outcome } : { status: 404, body: { error: 'Unknown press' } };
  }

  return { count: KEYS.length + TAIL_KEYS.length, frame, press, result, more, leaveMenu };
}

export { createAnswers };
