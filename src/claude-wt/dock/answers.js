// src/claude-wt/dock/answers.js
/**
 * Кнопки ответов на вопросы агента: что показать на четырёх клавишах и печать
 * ответа в терминал.
 *
 * Показывается вопрос из последнего ответа сессии активного окна WezTerm
 * (`choices` в state.json). Шаги: вопросы по очереди → Enter → пусто. Они живут
 * в памяти и привязаны к `choices.id`: новый ответ начинает с первого вопроса.
 *
 * Модуль печатает в терминал и нажимает Enter, поэтому:
 * - нажатие принимается только по текущей версии, а она меняется сразу, ещё до
 *   первого `await`, — одна версия не сработает дважды;
 * - запрос не несёт текста: он собирается здесь из проверенных `n` и буквы;
 * - решения принимаются по снимку, сделанному при приёме нажатия. Общее
 *   состояние во время ожиданий меняет опрос (`frame`);
 * - последняя проверка активного окна и `send` идут подряд, без `await`;
 * - неясная отправка не повторяется.
 *
 * Своего таймера нет: окно читается, только когда плагин просит кнопки.
 */
import { randomUUID } from 'node:crypto';
import { isWeztermPath } from '../taskbar-helpers.js';
import { pickPane, inputBox, hasMark } from '../wezterm-screen.js';
import { answerSvg } from './render-answers.js';

const KEYS = [1, 2, 3, 4];

// В остальных состояниях агент работает, спрашивает сам или о нём ничего не
// известно: печатать некуда.
const ANSWER_STATES = ['review', 'idle'];

// Пауза после шага: дребезг клавиши не ответит на следующий вопрос и не нажмёт
// Enter.
const PAUSE_MS = 500;

const MAX_SESSIONS = 100;

/** Проверка не прошла, ничего не отправлено. `message` уходит в http-ответ. */
class Refusal extends Error {}

const refuseIf = (bad, reason) => {
  if (bad) throw new Refusal(reason);
};

const squash = (text) => String(text).replace(/\s+/g, '');

/** Что делают клавиши на этом шаге, по порядку; пустых в списке нет. */
function actionsAt(choices, step) {
  const question = choices.questions[step];
  if (question) {
    return question.options.slice(0, KEYS.length).map((letter) => {
      const label = `${question.n}${letter}`;
      return { kind: 'option', label, text: `${label} `, paste: true };
    });
  }
  if (step === choices.questions.length) return [{ kind: 'enter', label: 'Enter', text: '\r', paste: false }];
  return [];
}

const isSame = (a, b) => Boolean(a && b) && a.kind === b.kind && a.text === b.text;

/** Дошёл ли текст, судя по полю ввода после неясной отправки. */
function arrived(box, action) {
  if (box === null) return false;
  return action.kind === 'enter' ? box === '' : squash(box).endsWith(squash(action.text));
}

function createAnswers({ winMan, wezterm, log, now = Date.now, randomId = randomUUID }) {
  // sessionId → { choicesId, step }; дольше всех не активная — первая.
  const memory = new Map();
  let current = null;
  let busy = false;
  let pausedAt = -Infinity;
  let lastError = '';

  /** Шаг сессии. Новый `choices.id` начинает с первого вопроса. */
  function stepOf(sessionId, choices) {
    const known = memory.get(sessionId);
    // Удалить и вставить — активная сессия уходит в конец очереди на забывание.
    memory.delete(sessionId);
    const entry = choices && known?.choicesId !== choices.id ? { choicesId: choices.id, step: 0 } : known;
    if (entry) memory.set(sessionId, entry);
    if (memory.size > MAX_SESSIONS) memory.delete(memory.keys().next().value);
    return entry?.step ?? 0;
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

  function look() {
    const hwnd = winMan.getActiveWindowId();
    const found = readWindow(hwnd)?.found;
    if (!found) return { hwnd, actions: [] };
    const { sessionId, state, choices } = found;
    const step = stepOf(sessionId, choices);
    const actions = choices && ANSWER_STATES.includes(state) ? actionsAt(choices, step) : [];
    return { hwnd, sessionId, state, choicesId: choices?.id, step, actions };
  }

  function frame() {
    let view;
    try {
      view = look();
      lastError = '';
    } catch (e) {
      if (e.message !== lastError) log(`streamdock: вопросы не прочитаны — ${e.message}`, 'error');
      lastError = e.message;
      view = { failed: true, actions: [] };
    }
    const id = JSON.stringify(view);
    // Версия случайная, а не хэш вида: вернулись в прежнее окно — она новая, и
    // запоздавшее нажатие по старой картинке не сработает.
    if (current?.id !== id) {
      const keys = KEYS.map((key, i) => {
        const action = view.actions[i];
        return { key, svg: action ? answerSvg(action.label, action.kind) : answerSvg('', 'blank') };
      });
      current = { id, view, keys, version: randomId() };
    }
    return { version: current.version, keys: current.keys };
  }

  const reply = (status, reason) => ({ status, body: reason ? { ...frame(), reason } : frame() });

  /** Всё то же, что при приёме нажатия? Читает state.json мимо кеша. */
  function checkSession({ hwnd, sessionId, choicesId, step, key, action }) {
    refuseIf(winMan.getActiveWindowId() !== hwnd, 'активно другое окно');
    const win = readWindow(hwnd, { fresh: true });
    refuseIf(!win, 'окно закрыто или это не WezTerm');
    const { pid, found } = win;
    refuseIf(!found, 'состояние сессии не прочитано');
    refuseIf(found.sessionId !== sessionId, 'в окне другая сессия');
    refuseIf(found.choices?.id !== choicesId, 'пришёл новый ответ');
    refuseIf(!ANSWER_STATES.includes(found.state), 'агент не ждёт ответа');
    refuseIf(!isSame(actionsAt(found.choices, step)[key - 1], action), 'вопрос изменился');
    return { pid, title: found.title, marks: found.choices.marks };
  }

  function checkScreen(raw, marks, action) {
    const box = inputBox(raw);
    refuseIf(box === null, 'на экране нет поля ввода');
    refuseIf(action.kind === 'enter' && box === '', 'поле ввода пустое');
    refuseIf(!hasMark(raw, marks), 'на экране не видно этого ответа');
  }

  /**
   * Текст ушёл. Сдвигается только ответ, на который нажимали: опрос во время
   * отправки мог уже увидеть новый, и он начинается с первого вопроса.
   */
  function advance({ sessionId, choicesId, step }) {
    pausedAt = now();
    const known = memory.get(sessionId);
    if (!known || (known.choicesId === choicesId && known.step === step)) {
      memory.set(sessionId, { choicesId, step: step + 1 });
    }
  }

  async function run(target) {
    const { hwnd, action } = target;
    const shown = action.kind === 'enter' ? 'Enter' : JSON.stringify(action.text);
    const times = [];
    const note = (text, level) => {
      const took = times.length ? ` (${times.join(', ')})` : '';
      log(`streamdock: ответ, сессия ${target.sessionId}, клавиша ${target.key}, ${shown}: ${text}${took}`, level);
    };
    const timed = async (name, start) => {
      const startedAt = now();
      try {
        return await start();
      } finally {
        times.push(`${name} ${now() - startedAt} мс`);
      }
    };

    let pid;
    let pane;
    let sending;
    try {
      const checked = checkSession(target);
      pid = checked.pid;
      const list = await timed('list', () => wezterm.list(pid));
      refuseIf(!list.ok, list.reason);
      const picked = pickPane(list.out, [checked.title]);
      refuseIf(picked.error, picked.error);
      pane = picked.pane;
      const screen = await timed('get-text', () => wezterm.getText(pid, pane));
      refuseIf(!screen.ok, screen.reason);
      checkScreen(screen.out, checked.marks, action);
      note('отправляю');
      // Пока читался экран, активным могло стать другое окно. Между этой
      // проверкой и отправкой не должно быть ни одного `await`.
      refuseIf(winMan.getActiveWindowId() !== hwnd, 'активно другое окно');
      sending = timed('send', () => wezterm.send(pid, pane, action.text, { paste: action.paste }));
    } catch (e) {
      // В тексте чужого исключения может быть путь с id сессии: наружу он не
      // уходит, только в лог.
      const reason = e instanceof Refusal ? e.message : 'проверка сорвалась';
      note(`отказ — ${reason}${e instanceof Refusal ? '' : `: ${e.message}`}`, 'warn');
      return reply(409, reason);
    }

    let sent;
    try {
      sent = await sending;
    } catch (e) {
      note(`сбой отправки — ${e.message}`, 'error');
      sent = { ok: false, unknown: true, reason: 'отправка сорвалась' };
    }
    if (sent.ok) {
      advance(target);
      note('отправлено');
      return reply(200);
    }
    if (!sent.unknown) {
      note(`не отправлено — ${sent.reason}`, 'warn');
      return reply(409, sent.reason);
    }

    // Текст мог уйти: сами не повторяем, один раз смотрим на поле.
    let box = null;
    try {
      const screen = await timed('get-text', () => wezterm.getText(pid, pane));
      if (screen.ok) box = inputBox(screen.out);
    } catch (e) {
      note(`поле не прочитано — ${e.message}`, 'warn');
    }
    if (arrived(box, action)) {
      advance(target);
      note(`отправлено, видно по полю — ${sent.reason}`, 'warn');
      return reply(200);
    }
    // Пауза нужна и здесь: двойное нажатие сразу после отказа напечатало бы
    // ответ второй раз. После неё решает человек, он видит поле.
    pausedAt = now();
    note(`неясно, отправлено ли, — ${sent.reason}`, 'error');
    return reply(500, sent.reason);
  }

  /**
   * Нажатие. Блокировка и смена версии — синхронно, до первого `await`.
   *
   * Версия сверяется с отданной, а вид перед этим не пересчитывается: человек
   * нажал то, что видел, и смену окна ловит проверка, уже с причиной отказа.
   */
  async function press(key, version) {
    const action = KEYS.includes(key) ? current?.view.actions[key - 1] : undefined;
    if (busy || !action || version !== current.version || now() - pausedAt < PAUSE_MS) return reply(409);
    const { hwnd, sessionId, choicesId, step } = current.view;
    busy = true;
    try {
      current = { ...current, version: randomId() };
      return await run({ hwnd, sessionId, choicesId, step, key, action });
    } finally {
      busy = false;
    }
  }

  return { count: KEYS.length, frame, press };
}

export { createAnswers };
