/** Pure helper functions for agent progress state. No external I/O. */
import { vendorOf, recordForSource, isTurnSource } from './vendors.js';

// Состояния, которые пишет хук wt-progress.sh на стороне агента. Всё
// остальное (включая его собственный `unknown`) для картинки — не состояние:
// рисовать по нему кружок было бы враньём, а не осторожностью.
const AGENT_STATES = ['active', 'question', 'review', 'idle'];

// Единственная форма ссылки, которую мы согласны показать и тем более отдать в
// аргумент `start`: строку пишет хук на другой машине из текста, который
// сочинил агент. Проверка целой строки, а не поиск подстроки — «…/pull/1 &&
// calc.exe» тоже содержит валидный префикс.
//
// Сегмент owner/repo — только то, что GitHub туда и пускает: буквы, цифры,
// точка, подчёркивание, дефис. Прежняя форма `[^/]+` («что угодно, кроме
// слэша») пропускала бы `&`, `|`, `"`, пробел и перевод строки внутри самого
// сегмента — `https://github.com/a&whoami/b/pull/1` проходил бы её целиком, а
// строка без `shell` уходит в `cmd.exe /c start`, и `&` разбирает уже сам
// cmd.exe. Форма та же, что и так вычисляет хук `wt-progress.sh`.
// Откуда пришёл ход (`turnFrom`, контракт с хуком ccfzf feat/quiet-head):
// человек, head, ребёнок, сосед, уведомление, обёртка, субагент.
const TURN_FROM = ['human', 'head', 'child', 'peer', 'notice', 'wrapper', 'subagent'];
// Состояния, в которых хук вправе сказать «тихо». В остальных поле не верится:
// вопрос и работа всегда зовут как раньше.
const QUIET_STATES = ['review', 'idle'];

const PR_URL_RE = /^https:\/\/github\.com\/[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+\/pull\/\d+$/;

// Вопросы последнего ответа агента (`choices`, контракт с хуком ccfzf).
const LETTERS = 'abcdefghijklmnopqrstuvwxyz';
const MAX_QUESTION = 999;
const MAX_MARKS = 60;
const MARK_RE = /^[\p{L}\p{N}]{20,40}$/u;

const isOptions = (options) => Array.isArray(options)
  && options.length >= 2 && options.length <= LETTERS.length
  && options.every((letter, i) => letter === LETTERS[i]);

/**
 * Вопросы для кнопок доски: `{ id, questions: [{ n, options }], marks }` или
 * `null`.
 *
 * Из `n` и `options` собирается текст, который служба печатает в терминал, а
 * `marks` решают, можно ли печатать. Файл пишет чужой процесс, поэтому любое
 * нарушение отбрасывает поле целиком: половина вопросов хуже, чем ни одного.
 */
function normalizeChoices(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const { id, questions, marks } = raw;
  if (typeof id !== 'string' || !id) return null;
  if (!Array.isArray(questions) || !questions.length) return null;
  const seen = new Set();
  for (const q of questions) {
    if (!Number.isInteger(q?.n) || q.n < 1 || q.n > MAX_QUESTION || seen.has(q.n)) return null;
    if (!isOptions(q.options)) return null;
    seen.add(q.n);
  }
  if (!Array.isArray(marks) || !marks.length || marks.length > MAX_MARKS) return null;
  if (!marks.every((m) => typeof m === 'string' && MARK_RE.test(m))) return null;
  return { id, questions: questions.map(({ n, options }) => ({ n, options: [...options] })), marks: [...marks] };
}

// Блоки кода финального ответа (`codeBlocks`, контракт с хуком ccfzf #79):
// до 3 последних, блок до 48 КБ, сумма до 64 КБ. Здесь — страховка сверху.
const MAX_CODE_BLOCKS = 10;
const MAX_CODE_TEXT = 256 * 1024;

/**
 * Блоки кода последнего ответа для `копир.` и `compact →` доски:
 * `[{ lang, text, truncated }]` по порядку или `[]`. Файл пишет чужой процесс:
 * не массив или хоть один кривой элемент — блоков нет вовсе (решение coord).
 */
function normalizeCodeBlocks(raw) {
  if (!Array.isArray(raw) || raw.length > MAX_CODE_BLOCKS) return [];
  const out = [];
  for (const b of raw) {
    if (!b || typeof b !== 'object' || Array.isArray(b)) return [];
    if (typeof b.text !== 'string' || !b.text || b.text.length > MAX_CODE_TEXT) return [];
    if (b.lang !== undefined && typeof b.lang !== 'string') return [];
    if (b.truncated !== undefined && typeof b.truncated !== 'boolean') return [];
    out.push({ lang: b.lang ?? '', text: b.text, truncated: b.truncated === true });
  }
  return out;
}

// В остальных состояниях агент работает, спрашивает сам или о нём ничего не
// известно: печатать некуда.
const ANSWER_STATES = ['review', 'idle'];
/**
 * Можно ли ответить на вопросы кнопками доски. Условие одно для самих кнопок
 * (dock/answers.js) и для метки `?` на кнопке сессии: метка обещает, что
 * кнопки ответов появятся. `choices` — уже после `normalizeChoices`.
 */
function canAnswer(progress) {
  return ANSWER_STATES.includes(progress?.state) && Boolean(progress.choices)
    && (!isTurnSource(progress.source) || (Boolean(progress.turnId) && progress.turnId === progress.choices.id));
}

// Ввод не должен откатываться на Claude, когда хук и индекс называют разных
// агентов: чужой `source`, строгий агент без своего — ход несогласован.
function validVendorTurn(progress) {
  const rec = vendorOf(progress?.vendor);
  const src = recordForSource(progress?.source);
  // По `id`: для чужого агента `vendorOf` каждый раз отдаёт новый объект.
  if (src && src.id !== rec.id) return false;
  if (rec.turnSource !== null && progress?.source !== rec.turnSource) return false;
  return rec.validTurn(progress ?? {});
}

// Поля контекста из чужих рук (state.json хука или `agent` дампа). Ноль — «не
// знаем»; мусор, а у токенов и доли и отрицательное, читаются как ноль.
function contextFields(raw) {
  return {
    contextPct: Number.isFinite(raw?.contextPct) ? raw.contextPct : 0,
    // Токены в контексте и доля до автокомпакта (ccfzf, Task 1): цвет и дугу
    // считают потребители по этим числам. Оба необязательны: старый ccfzf их не
    // пишет, и тогда всё остаётся на `contextPct`. Доля вне 0–100 — тоже ноль.
    contextTokens: Number.isFinite(raw?.contextTokens) && raw.contextTokens > 0 ? Math.trunc(raw.contextTokens) : 0,
    compactPct: Number.isFinite(raw?.compactPct) && raw.compactPct > 0 && raw.compactPct <= 100 ? Math.round(raw.compactPct) : 0,
  };
}

/**
 * Привести запись хука к тому, на что можно смотреть.
 *
 * Файл пишет чужой процесс на другой машине, поэтому доверия к форме нет:
 * незнакомое состояние и нечисловое время отбрасываются молча, а запись без
 * обоих полей превращается в `null` — «данных нет» отличается от «данные
 * говорят idle», и в списке это разные кружки.
 */
function normalizeProgress(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const state = AGENT_STATES.includes(raw.state) ? raw.state : null;
  const updated = Number.isFinite(raw.updated) ? raw.updated : 0;
  if (!state && !updated) return null;
  return {
    state,
    updated,
    ...(isTurnSource(raw.source) ? {
      source: raw.source, turnId: typeof raw.turnId === 'string' ? raw.turnId : '',
    } : {}),
    event: typeof raw.event === 'string' ? raw.event : '',
    message: typeof raw.message === 'string' ? raw.message : '',
    // Первая строка последнего ответа агента, одной строкой и без разметки.
    // Считает её хук, а не мы: транскрипты бывают на мегабайты и лежат на
    // сетевом диске, а у него тот же файл под рукой локально.
    //
    // Длина не ограничена ничем, кроме страховки в двести знаков: у каждого,
    // кто это показывает, своя ширина, и обрезает он сам — многоточием по
    // месту, а не вслепую на стороне хука.
    summary: typeof raw.summary === 'string' ? raw.summary : '',
    // На чём сессия остановилась в прошлый раз. В отличие от `summary`, не
    // стирается у работающей: та отвечает «что говорит сейчас», и у неё
    // честный ответ — ничего, а этот вопрос всё равно кто-нибудь задаст.
    lastSummary: typeof raw.lastSummary === 'string' ? raw.lastSummary : '',
    // Последний запрос человека, одной строкой. Считает хук из транскрипта
    // рядом со сводкой ответа. Не стирается у работающей: вопрос уже задан,
    // и пикер показывает его под карточкой вместе с ответом.
    prompt: typeof raw.prompt === 'string' ? raw.prompt : '',
    // Вопрос, на котором сессия стоит прямо сейчас: хук снимает его с аргументов
    // AskUserQuestion. Живёт только пока вызов не закрыт — у ждущей сессии это
    // единственное, что о ней стоит сказать, а после ответа поле пустеет.
    question: typeof raw.question === 'string' ? raw.question : '',
    // Сколько сессия стоила и насколько забит её контекст. Хуку этого не дают
    // — в его stdin нет ни токенов, ни денег; числа приходят от перехватчика
    // статуслайна и попадают в тот же файл (claude-wt-statusline.sh).
    //
    // Уже округлены на той стороне: доллары до доллара, проценты до процента.
    // Ноль здесь — «данных нет»: у сессии без перехватчика полей не будет
    // вовсе, а показывать «$0 0%» значило бы утверждать, что она бесплатна.
    costUsd: Number.isFinite(raw.costUsd) ? raw.costUsd : 0,
    ...contextFields(raw),
    // Начало текущего хода: момент последнего промпта. Ставит хук на своём
    // событии start. Ни `updated`, ни `started` из meta.json на вопрос «сколько
    // уже работает эта команда» не отвечают — первый сдвигается каждым вызовом
    // инструмента, второй считает всю сессию. Ноль — «сессия старше правки»,
    // и показывающий откатывается на прежний возраст.
    turnAt: Number.isFinite(raw.turnAt) ? raw.turnAt : 0,
    // Последний промпт человека или своего head (unix-с): пункты истории ответов
    // раньше него отвечены (dock/answers-history.js). Ноль — старый хук.
    humanAt: Number.isFinite(raw.humanAt) ? raw.humanAt : 0,
    // Семейство модели сессии (`opus`, `sonnet`, `haiku`, `fable` или другое
    // слово), пишет хук ccfzf рядом с сырым `model`. Пусто — модель неизвестна.
    // После `/model` отстаёт до следующего события хука (решение coord 05.12).
    modelFamily: typeof raw.modelFamily === 'string' ? raw.modelFamily.trim() : '',
    // Ветка проекта и PR, который сессия сделала. Считает хук: ветку он берёт
    // у git, ссылку — из хвоста транскрипта, и держит карту «ветка → PR», так
    // что поле переживает и рестарт сессии под новым id.
    branch: typeof raw.branch === 'string' ? raw.branch : '',
    pr_url: typeof raw.pr_url === 'string' && PR_URL_RE.test(raw.pr_url) ? raw.pr_url : '',
    // Тихий конец хода (решение Стаса 26.11): ход head начат не человеком,
    // закончен в review/idle, ребёнок работает — Стасу делать нечего, кнопка
    // не мигает и WezTerm не звенит. Решает хук ccfzf; здесь только контракт:
    // `true` бывает лишь у review/idle, всё прочее — как без поля (старый хук).
    quiet: raw.quiet === true && QUIET_STATES.includes(state),
    turnFrom: TURN_FROM.includes(raw.turnFrom) ? raw.turnFrom : '',
    // Конец последнего нетихого хода (unix-с, шкала `updated`); тихий ход его
    // переносит. Нужен, чтобы тихий ход не гасил итог для Стаса, который тот
    // ещё не видел (решение head 26.11). Ноль — старый хук, поля нет.
    loudAt: Number.isFinite(raw.loudAt) && raw.loudAt > 0 ? raw.loudAt : 0,
    // Вопросы последнего ответа для кнопок доски; непроверенное — null.
    choices: normalizeChoices(raw.choices),
    // Состояние верхнего ряда доски (контракт с хуком ccfzf, решение Стаса
    // 03.12). Пишет хук; поля нет (старый хук) — false.
    // `freeQuestion` — последний ответ спрашивает свободной фразой, без `1a`.
    // `apiError` — последний ход оборвался ошибкой API.
    // `fresh` — сессия чистая: ни одного хода человека после старта, `/clear`
    // или compact.
    freeQuestion: raw.freeQuestion === true,
    apiError: raw.apiError === true,
    fresh: raw.fresh === true,
    // Блоки кода финального ответа (этап 3): только для доски, наружу (пикер,
    // HA, дашборд) не уходят — `buildSessionList` их не берёт.
    codeBlocks: normalizeCodeBlocks(raw.codeBlocks),
    // Slash-команда промпта (человека или своего head), чей ход поставил
    // `codeBlocks` (`/sdd-compact`; `""` — не slash). Переносится и стирается
    // вместе с ними; `prompt` для этого не годится — его перезаписывает ход
    // извне (контракт ccfzf #79).
    codeBlocksCommand: typeof raw.codeBlocksCommand === 'string' ? raw.codeBlocksCommand.trim() : '',
  };
}

// Сколько секунд `active` может молчать. Число то же, что STALE_ACTIVE_AGE в
// ccfzf, там же замер: хук пишет на каждый вызов инструмента, и 99,99%
// промежутков не длиннее 600 с. Менять вместе с ccfzf, иначе панель, доска и
// пикер разойдутся.
const STALE_ACTIVE_S = 1800;

/**
 * `active`, молчащая дольше STALE_ACTIVE_S, — `idle` (`settle_stale` в ccfzf).
 *
 * Конец хода приходит не всегда: Esc посреди хода и убитый процесс `stop` не
 * шлют, и сессия «работала» бы сутками. `updated` и `event` прежние: когда
 * агент последний раз что-то сделал, от этого не меняется. `question` ждёт
 * человека часами и не трогается, запись без времени — тоже.
 *
 * Вопросов у такой записи нет: агент может ещё работать, и кнопки ответов по
 * ней не печатают (`createProgressReader`).
 *
 * Возвращает копию: исходная запись лежит в кеше и должна стареть сама.
 */
function settleStale(progress, nowSec) {
  if (progress?.state !== 'active' || !progress.updated) return progress;
  return nowSec - progress.updated > STALE_ACTIVE_S ? { ...progress, state: 'idle', choices: null } : progress;
}

/** Хук этого агента сливается с rollout дампа, а не заслоняет его. */
function rolloutHook(hook, vendor) {
  const rec = vendorOf(vendor);
  return rec.dumpMerge === 'rollout' && hook.source === rec.turnSource;
}

/**
 * Запасной путь состояния для строк чужого вендора (codex): у них нет файла
 * хука, а ccfzf кладёт в дамп компактное `agent` (`indexVendors`). Добавляет
 * запись тем id из `ids`, у кого записи хука нет. У собственного хука Codex
 * (`source: codex-choices`) дамп сохраняет contextPct и перекрывает старый
 * итог более свежим активным ходом. Остальные файлы хука главнее дампа;
 * поведение Claude не меняется.
 *
 * Запись проходит те же `normalizeProgress` и `settleStale`, что и файл хука:
 * незнакомое состояние отбрасывается, залипшая `active` гаснет так же.
 * Возвращает новый объект, `progress` не трогает.
 */
function withVendorAgents(progress, ids, vendors, nowSec = Date.now() / 1000) {
  const out = { ...(progress ?? {}) };
  for (const id of ids ?? []) {
    const agent = vendors?.[id]?.agent;
    if (!agent) continue;
    const value = normalizeProgress(agent);
    if (!value) continue;
    const hook = out[id];
    if (!hook) out[id] = settleStale(value, nowSec);
    else if (rolloutHook(hook, vendors[id].vendor)) {
      // Rollout telemetry keeps context usage; the choices hook does not
      // receive it. A newer working turn must hide old answers immediately.
      // Dump updated is integer mtime; turnAt and vendors[id].mtime retain subsecond precision.
      // A newer non-active rollout (e.g. turn_aborted) clears a stale hook active state.
      const rolloutAt = Math.max(value.updated, value.turnAt, Number.isFinite(vendors[id].mtime) ? vendors[id].mtime : 0);
      const staleActive = hook.state === 'active' && value.state && value.state !== 'active' && rolloutAt > hook.updated;
      const newerActive = value.state === 'active' && Math.max(value.updated, value.turnAt) > hook.updated;
      const current = staleActive || newerActive ? value : hook;
      out[id] = {
        ...current,
        ...(staleActive ? { humanAt: Math.max(hook.humanAt || 0, value.humanAt || 0) } : {}),
        contextPct: value.contextPct || hook.contextPct,
        contextTokens: value.contextTokens || hook.contextTokens,
        compactPct: value.compactPct || hook.compactPct,
      };
    }
  }
  return out;
}

/**
 * Контекст Claude-сессий из дампа (`indexContexts`) поверх записи хука.
 *
 * После сжатия в state.json остаются токены до сжатия: хук не находит
 * границу в транскрипте, а у простаивающей сессии следующих событий нет. ccfzf
 * кладёт поверх state.json ещё и status.json, и в `agent` живой Claude-строки
 * файла дампа числа верные; старый ccfzf его не пишет — тогда всё из файла. Берётся
 * только положительное, по каждому полю отдельно; всё остальное (состояние,
 * `updated`, `loudAt`) — из файла хука. `compactAt` — сессия сжата и не
 * продолжена (ключа нет, когда метки нет). Записей без файла хука не заводит.
 * Возвращает новый объект, `progress` не трогает.
 */
function withDumpContext(progress, ids, contexts) {
  const out = { ...(progress ?? {}) };
  for (const id of ids ?? []) {
    const raw = contexts?.[id];
    if (!out[id] || !raw) continue;
    const compactAt = Number.isFinite(raw.compactAt) ? raw.compactAt : 0;
    const fresh = Object.entries({ ...contextFields(raw), compactAt }).filter(([, value]) => value > 0);
    out[id] = { ...out[id], ...Object.fromEntries(fresh) };
  }
  return out;
}

/**
 * Что сессия говорит о себе одной строкой.
 *
 * Свежая сводка, а у работающей её нет: `summary` отвечает за текущий ход, а он
 * ещё идёт. Тогда берётся последняя известная — «на чём остановилась» полезнее
 * пустоты, и спрашивают ровно это.
 *
 * Считается здесь, чтобы строка была одна на всех читателей: пикер склеивал
 * `summary || lastSummary` у себя, а панель openHASP брала голый `summary` — и у
 * работающей сессии её строка на плате оставалась пустой (`-`), хотя в пикере
 * текст был.
 *
 * У сессии, стоящей на вопросе, всё это перебивает сам вопрос. Сводка отвечает
 * «чем закончила», а такая сессия ничем не закончила — она ждёт, и в списке от
 * неё нужно ровно одно: что у неё спросили. У shared там висела ссылка на PR —
 * ответ на прошлый вопрос человека, — пока на экране стоял вопрос агента.
 */
function sessionDescription(progress) {
  const question = typeof progress?.question === 'string' ? progress.question.trim() : '';
  if (question && progress?.state === 'question') return question;
  const summary = typeof progress?.summary === 'string' ? progress.summary.trim() : '';
  if (summary) return summary;
  return typeof progress?.lastSummary === 'string' ? progress.lastSummary.trim() : '';
}

/**
 * Когда сессия последний раз подавала признаки жизни, в epoch-секундах.
 *
 * Хук знает это точнее: он срабатывает на события самого агента. `lastSeen`
 * слота — «трекер видел окно», и у открытых сессий он обновляется каждую
 * секунду, даже когда в окне ничего не происходит. Берём хук, если он есть;
 * слот — только запасной вариант, пока хук не установлен или ещё не сработал.
 */
function lastActivityAt(slot, progress) {
  const fromHook = progress?.updated ?? 0;
  if (fromHook) return fromHook;
  const fromSlot = Number.isFinite(slot?.lastSeen) ? slot.lastSeen : 0;
  return fromSlot || null;
}

/**
 * Видел ли человек то состояние, в котором сейчас находится сессия.
 *
 * Окно, вышедшее на передний план после последней записи агента, — это
 * «посмотрел». Тот же признак использует сам Windows: подсветка кнопки на
 * таскбаре гаснет при переходе на окно, а не по таймеру.
 *
 * Сравнение нестрогое: обе метки в секундах, и переход в ту же секунду, что и
 * запись состояния, — это всё-таки переход после неё.
 *
 * Без данных агента вопрос не имеет смысла: показывать нечего, а значит и
 * увидеть было нечего.
 */
function seenSinceUpdate(slot, progress) {
  const updated = progress?.updated ?? 0;
  if (!updated) return false;
  const focusedAt = Number.isFinite(slot?.focusedAt) ? slot.focusedAt : 0;
  return focusedAt >= updated;
}

/**
 * Признаки тихого хода (`quiet` хука) для тех, кто решает, звать ли человека:
 * кнопка на панели задач и доска. Считаются здесь, чтобы ответ был один.
 *
 * `agentUnread` — «непросмотрено» в слоте новее фокуса окна. `agentLoudUnseen` —
 * окно не выходило вперёд после последнего нетихого хода, его итог не видели.
 */
function quietFlags(slot, progress) {
  const focusedAt = Number.isFinite(slot?.focusedAt) ? slot.focusedAt : 0;
  const unreadAt = Number.isFinite(slot?.unreadAt) ? slot.unreadAt : 0;
  const loudAt = progress?.loudAt ?? 0;
  return {
    agentQuiet: progress?.quiet === true,
    agentUnread: unreadAt > 0 && unreadAt > focusedAt,
    agentLoudUnseen: loudAt > 0 && focusedAt < loudAt,
  };
}

export {
  AGENT_STATES, normalizeProgress, normalizeChoices, sessionDescription, lastActivityAt, seenSinceUpdate,
  quietFlags, settleStale, canAnswer, validVendorTurn, withVendorAgents, withDumpContext,
  normalizeCodeBlocks, PR_URL_RE,
};
