import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { getWindowById, getWindows, getActiveWindowId } from '../windows.js';
import { placeWindowByConfig } from '../placement.js';
import { getMonitorByPoint } from '../monitors.js';
import { getClaudeWtConfig, isTerminalWindow } from './index.js';
import { claudeWtSessions } from './view.js';
import { readState } from './state.js';
import { loadSessionIndexFor, loadProjectOwnersFor } from './sessions.js';
import { isLocalCwd } from './restore-helpers.js';
import { resolveSession } from './tracker-helpers.js';
import { stripTitleDecoration } from './title-helpers.js';
import {
  pickOpenProjectSession, planLaunchNew, planWtLaunch, profileForTerminal, promptLaunch, modelLaunch, sessionNameFor,
  agentLaunch, agentPromptLaunch, codexCwdProblem, shellLaunch, resumePromptLaunch,
} from './project-helpers.js';
import { vendorOf } from './vendors.js';
import { chooseTerminal } from './terminal-helpers.js';
import { waitForNewWindow } from './restore.js';
import { spawnTerminal, minimizeNewWindow } from './background-window.js';
import { cursorRule, placeByCursor } from './cursor-place.js';
import { placeInDefaultZone } from './default-zone.js';
import { focusTerminalWindow } from './focus-terminal.js';
import { isWeztermPath } from './taskbar-helpers.js';
import { startTiming, noTiming } from './timing.js';

function terminalWindows() {
  return getWindows().filter(isTerminalWindow);
}

/**
 * Open WT window whose decoration-stripped title equals `title`.
 * Covers the gap before the ccfzf dump catches up and the daemon binds a slot.
 */
function findOpenTerminalByTitle(title, { list = terminalWindows, skip } = {}) {
  const want = stripTitleDecoration(title);
  if (!want) return null;
  for (const w of list()) {
    if (!skip?.has(w.id) && stripTitleDecoration(w.getTitle()) === want) return w;
  }
  return null;
}

/**
 * Искатель окна только что запущенной сессии. Тёзки, открытые к этому мигу, —
 * не оно: его зовут сразу после spawn, когда `claude` своё окно ещё не назвал, а
 * без отсева в зону уезжало бы уже стоящее окно (`home` таких много).
 */
function spawnedWindowFinder(title, list = terminalWindows) {
  const want = stripTitleDecoration(title);
  const old = new Set(list().filter(w => stripTitleDecoration(w.getTitle()) === want).map(w => w.id));
  return t => findOpenTerminalByTitle(t, { list, skip: old });
}

// Окно ждём дольше, чем кажется нужным: `wt.exe` рисуется за полсекунды, но
// заголовок ему ставит уже сам `claude -n`, а тот поднимается на удалённой
// машине через ssh. Пятнадцать секунд — с запасом на холодный старт; не нашли
// за это время — значит и не найдём, а не «подождём ещё».
const WINDOW_WAIT_MS = 15000;
const WINDOW_POLL_MS = 250;
// Пауза между появлением окна и фокусом.
//
// Была 4000 мс — ровно столько, чтобы пересидеть обоих, кто двигает окно новой
// сессии: автопостановщик (такт 1.5 с плюс задержка 1 с) и демон claude-wt,
// привязывающий сессию к слоту за два тика и способный увести окно на чужой
// стол. Ждать их приходилось потому, что переход на другой стол оставляет
// передним что придётся, и фокус, взятый раньше переноса, у человека отбирали.
//
// Ждать больше нечего, и потому умолчание — ноль. Демон, уйдя за окном на его
// стол, сам делает это окно передним (см. `claudeWtTick`, ветка `follow`), а
// геометрию слота окно получает здесь же, до фокуса. Ждать «на всякий случай»
// нечего: окно найдено по точному заголовку, а его ставит уже поднявшийся
// `claude`, а не пустая рама, — то есть терминал к этому моменту нарисован.
// Всякое другое число здесь было бы тем же гаданием, от которого эта правка и
// уходит: прежние 4000 мс никто не измерял, а стоили они две трети всей
// задержки.
//
// Страховка на случай, если терминал всё-таки переставит себя после нас,
// двойная и обе не наши: `placeWindow()` повторяет промах, а тик демона
// поставит окно на место, как ставил всегда.
//
// Настройкой, а не константой: цена ошибки — отобранный у человека фокус или
// вернувшийся прыжок окна, и чинить это перевыкаткой кода на живой машине
// незачем.
const PLACEMENT_SETTLE_MS = 0;

/**
 * Пауза из конфига, с откатом на константу.
 *
 * Отказ конфига здесь не повод не фокусировать окно: оно уже открыто и ждёт
 * человека, а всё, чего мы лишаемся, — подобранного числа вместо умолчания.
 * `getClaudeWtConfig()` бросает, когда файла нет вовсе (так и живут тесты, и
 * любая машина без установки), и без этого отката хвост `focusSpawnedWindow`
 * умирал бы в `.catch()` строкой в журнале — окно открылось, фокуса нет.
 */
const settleMsFromConfig = () => {
  try {
    const raw = getClaudeWtConfig().focusSettleMs;
    return Number.isFinite(raw) && raw >= 0 ? raw : PLACEMENT_SETTLE_MS;
  } catch {
    return PLACEMENT_SETTLE_MS;
  }
};

const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));

/**
 * Поставить только что открытое окно туда, где эта сессия стояла раньше.
 *
 * Тем же слотом и той же дорогой, что и демон, — но сразу, а не через две
 * секунды. Демону ждать приходится: заголовок при входе в сессию скачет
 * (`shell` → `claude` → имя сессии), и он привязывает окно к слоту только
 * после `stableTicks` одинаковых тиков, иначе окно уехало бы в слот
 * промежуточного заголовка. Здесь ждать нечего: окно найдено по точному
 * заголовку, который мы сами и задали при запуске, — сомнений, чья это
 * сессия, нет вовсе.
 *
 * Ради этого всё и затевалось. Замер на popstas-pc: фокус доходил до окна за
 * 947 мс, а демон двигал и растягивал его на 1.9 с — и вот этот прыжок из
 * терминальской геометрии в свою человек и видел как «окно наконец
 * открылось». Поставленное заранее окно демон на своём тике уже не двигает:
 * `placeWindow()` пропускает то, что и так стоит на месте.
 *
 * `defaultZone` — окно новое: зона по умолчанию (`default-zone.js`) главнее и
 * курсора, и слота, а не применилась — дорога ниже.
 *
 * Отказ здесь ничего не отменяет: слота может не быть вовсе (сессия с этим
 * именем открывается впервые), состояние может не прочитаться — окно всё
 * равно откроется и получит фокус, просто там, куда его поставил терминал.
 *
 * Ответ — номер стола, на который окно поставлено (1-based, как в слоте), либо
 * `null`. Зовущий передаёт его фокусу, и тот не спрашивает у Windows то, что
 * мы только что сами и сделали.
 */
/**
 * Поставить окно на экран под курсором — без всякой памяти о прежнем месте.
 *
 * Отдельно от `placeSpawnedWindow` ровно потому, что та начинает с поиска
 * слота, а здесь искать нечего.
 */
async function placeAtCursor(win, cursor, deps = {}) {
  const { place = placeWindowByConfig, monitorAt = getMonitorByPoint } = deps;
  return placeByCursor(cursorRule({ win, cursor, slot: null, monitorAt }), place, 'a new window');
}

async function placeSpawnedWindow(win, title, mark = noTiming, cursor = null, deps = {}) {
  // `raise: false` — поставить, не поднимая: `placeWindow()` без `isBulk`
  // делает окну `bringToTop()`, а это тот же вызов, которым отдают фокус.
  // Так ставится ребёнок head-сессии на откате, когда плана зон нет.
  const { raise = true, monitorAt = getMonitorByPoint, defaultZone = false, placeDefault = placeInDefaultZone } = deps;
  // Раньше чтения слота: он ходит на сетевой диск, а спрашивать там нечего.
  if (defaultZone && await placeDefault(win, cursor, { raise })) {
    mark('place');
    return null;
  }
  const place = deps.place ?? (raise ? placeWindowByConfig : rule => placeWindowByConfig(rule, { isBulk: true }));
  let slot = null;
  try {
    const cfg = getClaudeWtConfig();
    const state = readState(cfg.statePath);
    const sessionIndex = loadSessionIndexFor(cfg);
    const resolved = resolveSession(stripTitleDecoration(title), sessionIndex, state.slots);
    slot = resolved ? state.slots[resolved.id] : null;
  } catch (e) {
    console.error(`[claude-wt] no remembered place for ${title}: ${e.message}`);
  }
  mark('slot');
  // Курсор главнее памяти о месте, и это решение. Слот — где окно этой сессии
  // стояло когда-то; курсор — куда человек попросил прямо сейчас, включив
  // галку и поставив мышь. Явная сегодняшняя просьба обязана перебивать
  // вчерашнюю неявную, иначе галка работала бы только у сессий, которых эта
  // машина ещё не видела, — то есть через раз и необъяснимо.
  //
  // Размер при этом остаётся от слота, если слот есть: переезд на соседний
  // экран — это про экран, а не про то, чтобы забыть, каким окно было.
  const target = cursor
    ? cursorRule({ win, cursor, slot, monitorAt })
    : slot?.bounds && { rule: { window: win.id, ...slot.bounds }, primary: true };
  if (!target) return null;
  // Курсор отменяет и стол, а не только экран. Стол из слота — где окно этой
  // сессии стояло вчера; названная точка — сегодняшняя просьба «открывай там,
  // где я смотрю», и читается она буквально: окно, уехавшее следом на
  // запомненный стол, утащило бы туда и человека, то есть галка отменяла бы
  // сама себя. Правило общее с восстановлением (`launchPlan`): разойдись они,
  // один и тот же курсор давал бы разный стол в зависимости от того, помнит ли
  // трекер эту сессию.
  if (!cursor && slot?.desktop) target.rule.desktop = slot.desktop;
  if (!(await placeByCursor(target, place, title))) return null;
  mark('place');
  return target.rule.desktop ?? null;
}

/**
 * Дождаться окна только что запущенной сессии и сфокусировать его.
 *
 * Зачем это вообще нужно: `wt.exe` запускает фоновый процесс службы MQTT, а
 * Windows отдаёт передний план только процессу, который им уже владеет либо
 * получил последнее событие ввода. Новый терминал — ни то, ни другое, и его
 * окно то открывается за чужими, то вовсе оказывается свёрнутым; выглядит это
 * случайным, потому что случайно и есть — гонка с тем, кто в этот момент
 * владеет передним планом. Здесь окно поднимают явно, и это работает без
 * всякой грамоты: `bringToTop()` в node-window-manager подцепляет свой ввод к
 * потоку переднего окна (`AttachThreadInput`), а такой подъём Windows не
 * запрещает.
 *
 * Фокус идёт через `focusTerminalWindow`, а не через голый `focusWindowById`:
 * демон к этому моменту мог увести окно на стол слота, а фокус на окне с
 * чужого стола Windows отдаёт молча и без результата.
 *
 * Зависимости — аргументами: без них проверить можно было бы только настоящие
 * четыре секунды ожидания.
 */
async function focusSpawnedWindow(title, deps = {}) {
  const {
    // Умолчание считается здесь же, до первого ожидания: снимок тёзок.
    findWindow = spawnedWindowFinder(title, deps.listWindows),
    focus = focusTerminalWindow,
    wait = sleep,
    now = Date.now,
    waitMs = WINDOW_WAIT_MS,
    pollMs = WINDOW_POLL_MS,
    settleMs = settleMsFromConfig(),
    place = placeSpawnedWindow,
    mark = noTiming,
    cursor = null,
    raise = true,
  } = deps;
  const deadline = now() + waitMs;
  let w = findWindow(title);
  while (!w && now() < deadline) {
    await wait(pollMs);
    w = findWindow(title);
  }
  if (!w) {
    mark('window:not-found');
    return false;
  }
  mark('window');
  await wait(settleMs);
  mark('settle');
  // Место — раньше фокуса: окно, которое сначала получает ввод, а через
  // секунду прыгает в свою геометрию, человек читает как «открылось только
  // сейчас», и вся экономия предыдущих звеньев пропадает зря.
  // `raise` уходит и в постановку: `placeSpawnedWindow` без него ставит окно
  // через `placeWindow()` с `bringToTop()`, а это тот же вызов, что отдаёт
  // фокус, — окно в фоне всплывало бы поверх (решение Стаса 04.12).
  const placed = await place(w, title, mark, cursor, { raise, defaultZone: true });
  // `raise: false` — окно в фоне: место как у всех, но ни фокуса, ни
  // переключения стола, ни подъёма при постановке. Так открываются входящие из
  // Telegram — окно приходит само, без просьбы человека, и выдёргивать его из
  // работы нельзя.
  if (!raise) {
    mark('focus:skipped');
    return true;
  }
  // Ребёнок head-сессии отвечает объектом, и в нём всегда `focus: false`:
  // окно ребёнка никогда не берёт фокус (решение Стаса 04.12). Сюда ребёнок и
  // так не доходит — session-new зовёт его хвост с `raise: false`; ветка —
  // вторая страховка на случай зовущего без флага.
  if (placed && typeof placed === 'object') {
    if (placed.focus === false) {
      mark('focus:skipped');
      return true;
    }
    return focus(w.id, mark, placed.desktop ?? null);
  }
  return focus(w.id, mark, placed);
}

/**
 * Поднять окно, которого не было до запуска.
 *
 * Отличается от `focusSpawnedWindow` тем, чего у зовущего нет: заголовка.
 * Просьба открыть сессию несёт только `id` и каталог, а заголовок ставит уже
 * сам `claude` на той стороне ssh. Зато запуск здесь ровно один, и «окно, чьего
 * hwnd не было среди терминалов минуту назад» означает наше окно однозначно —
 * тем же признаком ловит окна `launchPlan` при восстановлении.
 *
 * Пауза перед фокусом — та же и по той же причине, что в `focusSpawnedWindow`:
 * за неё успевают автопостановщик и демон, а фокус, взятый раньше них, у
 * человека отберут.
 */
async function focusNewTerminalWindow(knownIds, deps = {}) {
  const {
    waitForWindow = waitForNewWindow,
    focus = focusTerminalWindow,
    wait = sleep,
    waitMs = WINDOW_WAIT_MS,
    settleMs = settleMsFromConfig(),
    mark = noTiming,
    cursor = null,
    placeAt = placeAtCursor,
    // `true` ставит тот, кто открыл новую сессию; возврат старой — без зоны.
    defaultZone = false,
    placeDefault = placeInDefaultZone,
    // Место закрытого мёртвого окна (`reopen`): главнее и зоны, и курсора.
    bounds = null,
    place = placeWindowByConfig,
    // pid запущенного `wezterm-gui` (только с `bounds`): место достаётся своему окну.
    ownPid,
    getWindow = getWindowById,
  } = deps;
  // Трей поднимает несколько мёртвых сессий разом, и «первое новое окно» у них
  // одно на всех. Не нашлось по pid — окно берётся как без него, но места не
  // получает: оно может быть чужим, а своё поставит демон по слоту.
  const own = ownPid && await waitForWindow({ has: id => knownIds.has(id) || getWindow(id)?.processId !== ownPid }, waitMs);
  const win = own || await waitForWindow(knownIds, ownPid ? 0 : waitMs);
  if (!win) {
    mark('window:not-found');
    return false;
  }
  mark('window');
  await wait(settleMs);
  mark('settle');
  // Не `placeSpawnedWindow`: та начинает с поиска слота по заголовку, а
  // заголовка здесь нет вовсе (его ставит уже сам `claude` на той стороне
  // ssh) — и поиск сходил бы на сетевой диск за списком сессий ради
  // заведомого промаха. Слота у такой сессии и не бывает: эта машина видит
  // её впервые.
  if (!bounds) {
    const zoned = defaultZone && await placeDefault(win, cursor);
    if (!zoned && cursor) await placeAt(win, cursor);
  } else if (own || !ownPid) {
    await placeByCursor({ rule: { window: win.id, ...bounds }, primary: true }, place, 'a reopened window');
  }
  return focus(win.id, mark);
}

/**
 * Поднять **эту** сессию по её id — ту самую, а не новую в её каталоге.
 *
 * Нужна там, где `restoreClaudeSessions` бессильна: та поднимает сессию по
 * слоту (`state.slots`), то есть только ту, чьё окно эта машина когда-то
 * видела. Список пикера приезжает от ccfzf со ssh-хоста и знает сессии, чьи
 * окна стоят на другой машине или закрыты вовсе; попросить открыть такую
 * здесь — обычное дело, а слота у неё нет и не было. Раньше просьба падала в
 * ветку «известен каталог» и человек получал пустую `claude -n` вместо своей
 * сессии, причём молча: у публикации в MQTT ответа нет.
 *
 * Резюмировать есть чем: `claudeWt.launch.args` — тот же шаблон
 * `ccfzf --session {id} --kiosk`, которым восстановление возвращает сессию
 * после падения машины. Профиль терминала даёт каталог (`profileForTerminal`):
 * проекта-владельца из дампа (`projectCwd`, у сессии из worktree — основной
 * репо), иначе тот, что приехал в теле просьбы, — собранная в пикере команда
 * `wt.exe` профиля не знает.
 *
 * `bounds` — место только что закрытого мёртвого окна (`reopen`): новое встаёт
 * на него, скрытому запуску не передаётся. Без него геометрии здесь нет и взяться
 * ей неоткуда: слот — это память о прежнем месте окна, а его-то и нет. Окно
 * встаёт туда, куда его поставит терминал; дальше его подхватят
 * автопостановщик и демон, который тут же заведёт слот — и следующий подъём
 * этой сессии пойдёт уже прежней дорогой.
 *
 * Зависимости — вторым аргументом: без них проверять пришлось бы настоящим
 * запуском терминала.
 */
async function resumeClaudeSession({
  id, cwd = '', terminal, cursor = null, bounds = null, promptB64 = '', name = '', background = false, markBackground,
} = {}, deps = {}) {
  const {
    cfg = getClaudeWtConfig(),
    spawnProcess = spawn,
    listWindows = terminalWindows,
    focusNew = focusNewTerminalWindow,
    minimizeNew = minimizeNewWindow,
    activeId = getActiveWindowId,
    // Владелец каталога сессии (`projectCwd` дампа) — у сессии из worktree
    // профиль основного проекта. Пусто — дамп поля не несёт или в `id`
    // приехало имя (`/rename`), а не id: профиль по каталогу, как раньше.
    projectCwdOf = sid => loadProjectOwnersFor(cfg)[sid] ?? '',
  } = deps;
  const sessionId = typeof id === 'string' ? id.trim() : '';
  if (!sessionId) return { ok: false, reason: 'id is required' };
  // Местную сессию (`features.localSource`) шаблон ssh не поднимет: на
  // ssh-хосте её нет (isLocalCwd в restore-helpers.js).
  if (isLocalCwd(cwd)) return { ok: false, action: 'local', reason: `local session (${cwd}): resume launches over ssh` };
  const mark = deps.mark ?? startTiming(`resume ${sessionId}`);
  // Блок `launch`, а не `launchNew`: здесь собирается возобновление сессии, и
  // старость конфига судится по тому блоку, из которого берётся шаблон.
  const { chosen, message } = chooseTerminal(terminal, cfg, 'launch');
  if (message) console.error(message);
  const launch = promptB64 ? resumePromptLaunch(cfg) : cfg.launch;
  if (!launch) return { ok: false, reason: 'claudeWt.launch has no `ccfzf --session {id}` command to carry a message' };
  if (background && typeof markBackground !== 'function') {
    return { ok: false, reason: 'background: этот процесс не ведёт отметки скрытых сессий' };
  }
  const { command, args } = planWtLaunch({
    launch,
    vars: { id: sessionId, promptB64 },
    profile: profileForTerminal(projectCwdOf(sessionId) || cwd, chosen.name, cfg),
    terminal: chosen.entry,
    retry: cfg.launch,
  });
  if (!command) {
    return { ok: false, reason: 'claudeWt: no terminal named by the request or the config' };
  }
  // Скрытый запуск: отметка до spawn, окно сворачивается без фокуса.
  const prevActive = background ? activeId() : 0;
  const hidden = background ? markBackground(sessionId, name) : null;
  const follow = background
    ? (known, { pid }) => minimizeNew(known, { prevActive, pid }).then(hwnd => hwnd && hidden?.attach(hwnd))
    : focusNew;
  const failed = spawnAndFollow({
    command, args, listWindows, spawnProcess, focusNew: follow, mark, cursor, what: sessionId, hideCfg: background && cfg,
    deps: bounds && !background ? { ...deps, bounds } : deps,
  });
  if (failed) hidden?.drop();
  return failed ?? { ok: true, action: 'resume', sessionId };
}

/**
 * Запустить терминал и хвостом поднять его новое окно. Не запустился —
 * отказ `{ok: false, action: 'spawn'}`, иначе `null`.
 */
function spawnAndFollow({ command, args, listWindows, spawnProcess, focusNew, mark, cursor, deps, what, defaultZone = false, hideCfg }) {
  // Список окон снимается до запуска: после него новое окно уже не отличить.
  const known = new Set(listWindows().map(w => w.id));
  mark('windows-list');
  let pid;
  let child;
  try {
    pid = spawnTerminal((...a) => (child = spawnProcess(...a)), command, args, hideCfg);
  } catch (e) {
    return { ok: false, action: 'spawn', reason: e.message };
  }
  mark('spawn');
  // Окно WezTerm принадлежит самому запущенному процессу; у `wt.exe` — нет.
  const ownPid = deps.bounds && isWeztermPath(command) ? child?.pid : undefined;
  // Хвостом, как у `openClaudeProject`, и `.catch()` по той же причине:
  // необработанное отклонение роняет процесс, в котором живут экспорт в Home
  // Assistant и сторож демона.
  focusNew(known, { ...deps, mark, cursor, defaultZone, pid, ownPid }).catch((e) => {
    console.error(`[claude-wt] failed to focus ${what}: ${e.message}`);
  });
  return null;
}

/**
 * Новый агент `id` в каталоге pc-virt — «Открыть в codex» / «Open in
 * Antigravity» пикера (просьба `claude-<id>-new`) и клавиша `agent` доски.
 *
 * Окно открывается шаблоном `agentLaunch` (`ccfzf --codex-new '{cwd}' --kiosk`
 * на ssh-стороне): имя `<dir>-codex` и сам запуск `claude-wt agent codex` решает
 * ccfzf, заголовок окна — имя в шине, по нему демон и привяжет окно. Дальше —
 * как у `resumeClaudeSession`: профиль по каталогу, новое окно ловится как
 * «терминал, чьего hwnd не было до запуска», геометрии нет.
 *
 * Обёртки переподключения нет: шаблон не передаёт `{id}`, а id нового агента
 * менеджер не знает (`planWtLaunch`, `passesId`).
 *
 * `promptB64` — задача из окна ask (просьба `terminal-agent-prompt`): шаблон
 * берётся из `agentPromptLaunch`, `name` — имя новой сессии.
 */
async function openAgentInDir(id, { cwd, terminal, cursor = null, name = '', promptB64 = '', background = false, markBackground } = {}, deps = {}) {
  const { openNew } = vendorOf(id);
  if (!openNew) return { ok: false, reason: `агент ${id} не открывается в каталоге` };
  if (background && (!promptB64 || typeof markBackground !== 'function')) {
    return { ok: false, reason: 'background: нужны промпт и служба скрытых сессий' };
  }
  return openInDir({
    pendingAgent: background ? id : null, markBackground,
    cwd, terminal, cursor, action: `${id}-new`, ownBlock: openNew.launchKey,
    planOf: (cfg) => (promptB64 ? agentPromptLaunch(cfg, id, background) : agentLaunch(cfg, id)),
    vars: { name, promptB64, ...(background && { sessionId: randomUUID() }) },
    missing: promptB64
      ? `no \`ccfzf ${openNew.ccfzfFlag} '{cwd}'\` to carry a prompt; check claudeWt.${openNew.launchKey} and claudeWt.launch`
      : `claudeWt.launch has no \`ccfzf --session {id}\` to derive ${id}-new from; set claudeWt.${openNew.launchKey}`,
  }, deps);
}

/**
 * Шелл в каталоге pc-virt — пункт `terminal` меню «ещё…» доски, тот же
 * результат, что «Open terminal» пикера. Шаблон — `shellLaunch`
 * (`claudeWt.launchShell` или выведенный из `launch`), дальше всё как у
 * `openAgentInDir`: каталог проверяется той же `codexCwdProblem`, окно
 * ловится как новое окно терминала.
 */
async function openShellInDir({ cwd, terminal, cursor = null } = {}, deps = {}) {
  return openInDir({
    cwd, terminal, cursor, action: 'shell', ownBlock: 'launchShell', planOf: shellLaunch,
    missing: 'claudeWt.launch has no `ccfzf --session {id}` to derive a shell from; set claudeWt.launchShell',
  }, deps);
}

/** Новое окно терминала в каталоге pc-virt по шаблону `planOf(cfg)`. */
async function openInDir({ cwd, terminal, cursor, action, ownBlock, planOf, missing, vars = {}, pendingAgent, markBackground }, deps) {
  const {
    cfg = getClaudeWtConfig(),
    spawnProcess = spawn,
    listWindows = terminalWindows,
    focusNew = focusNewTerminalWindow,
  } = deps;
  const problem = codexCwdProblem(cwd);
  if (problem) return { ok: false, reason: problem };
  const dir = cwd.trim();
  const launch = planOf(cfg);
  if (!launch) return { ok: false, reason: missing };
  const mark = deps.mark ?? startTiming(`${action} ${dir}`);
  const block = Array.isArray(cfg[ownBlock]?.args) && cfg[ownBlock].args.length ? ownBlock : 'launch';
  const { chosen, message } = chooseTerminal(terminal, cfg, block);
  if (message) console.error(message);
  const { command, args } = planWtLaunch({
    launch,
    vars: { ...vars, cwd: dir },
    profile: profileForTerminal(dir, chosen.name, cfg),
    terminal: chosen.entry,
  });
  if (!command) {
    return { ok: false, reason: 'claudeWt: no terminal named by the request or the config' };
  }
  const prevActive = pendingAgent ? (deps.activeId ?? getActiveWindowId)() : 0;
  const minimizeNew = deps.minimizeNew ?? minimizeNewWindow;
  const hidden = pendingAgent ? markBackground(vars.sessionId, vars.name, { pendingAgent }) : null;
  const follow = pendingAgent
    ? (known, { pid }) => minimizeNew(known, { prevActive, pid }).then(hwnd => hwnd && hidden?.attach(hwnd))
    : focusNew;
  const failed = spawnAndFollow({
    command, args, listWindows, spawnProcess, focusNew: follow, mark, cursor, deps,
    what: `${action} in ${dir}`, defaultZone: true, hideCfg: pendingAgent && cfg,
  });
  if (failed) hidden?.drop();
  return failed ?? { ok: true, action };
}

/**
 * Focus the last open Claude session for a project cwd, or spawn a fresh
 * `claude -n <name>` there when none is on screen — `<name>` defaults to
 * `basename(cwd)`, but at `reuseOpen: false` it comes straight from the
 * request body instead (see below).
 *
 * `reuseOpen: false` — «заведи ещё одну»: оба поиска пропускаются, и терминал
 * открывается всегда. Просьба приходит от `^N` в ccfzf-picker, где человек
 * нажимает её именно потому, что сессия уже есть и нужна вторая. Умолчание
 * `true` оставляет проектный хоткей и Enter прежними.
 *
 * Ответ возвращается сразу после `spawn`, но работа на этом не кончается:
 * окно новой сессии поднимает `focusSpawnedWindow` отдельным хвостом — см.
 * его докстроку о том, почему без этого терминал открывается за чужими окнами
 * или свёрнутым. Найденное окно (обе ветки `focus*`) поднимается на месте:
 * там ждать нечего, окно уже стоит там, где стояло.
 *
 * `promptB64` — первый промпт новой сессии, уже base64 (просьба
 * `terminal-prompt`, разбор — `promptFromRequest`). С ним команда берётся из
 * `promptLaunch`, а не из `launchNew`: тот же шаблон с хвостом, уносящим
 * промпт в claude. Искать открытую сессию с промптом бессмысленно — промпт
 * просили отдать новой, — поэтому вызывающий ставит `reuseOpen: false`.
 *
 * `model` — модель новой сессии (просьбы `terminal-new` и `terminal-prompt`, разбор —
 * `modelFromRequest`): команда берётся из `modelLaunch`, `--model` встаёт внутрь
 * скрипта `launchNew`; с промптом обе части собирает `promptLaunch`.
 * `effort` (только `terminal-prompt`, разбор — `effortFromRequest`) едет той же
 * дорогой флагом `--effort`.
 *
 * `background` — скрытый запуск (окно ввода задачи): `markBackground(sessionId,
 * name)` ставит отметку до spawn, окно сворачивается без фокуса; курсор и слот
 * такому окну не нужны. Ответ отметки — `{attach(hwnd), drop()}`.
 *
 * @param {{ cwd: string, name: string, profile?: string, reuseOpen?: boolean, terminal?: string, cursor?: {x: number, y: number} | null, promptB64?: string, model?: string, effort?: string, background?: boolean, markBackground?: Function }} opts
 * @returns {Promise<{ ok: boolean, action?: string, reason?: string, sessionId?: string, sessionName?: string }>}
 */
async function openClaudeProject({
  cwd, name, profile, reuseOpen = true, terminal, cursor = null, promptB64 = '', model = '',
  effort = '', background = false, markBackground,
} = {}, deps = {}) {
  const {
    spawnProcess = spawn,
    listWindows = terminalWindows,
    focusNew = focusNewTerminalWindow,
    focusByTitle = focusSpawnedWindow,
    minimizeNew = minimizeNewWindow,
    activeId = getActiveWindowId,
  } = deps;
  if (typeof cwd !== 'string' || !cwd || typeof name !== 'string' || !name) {
    return { ok: false, reason: 'cwd and name are required' };
  }
  const sessionName = sessionNameFor({ cwd, name, reuseOpen });
  const mark = startTiming(`open ${sessionName}`);

  // Просьбе «заведи ещё одну» оба поиска не нужны и вредны: первый поднял бы
  // ту самую сессию, рядом с которой просят открыть новую, а второй — её окно
  // по заголовку. Заодно не читается список сессий, а он ходит на сетевой диск.
  //
  // `brief: true` — по той же причине, только для тех просьб, где список всё же
  // нужен: состояние агента здесь ни на что не влияет, а читается дольше всего
  // остального вместе взятого (замер: 1.43 с из 1.47 с до spawn).
  if (reuseOpen) {
    let res;
    try {
      res = claudeWtSessions({ mark, brief: true });
    } catch (e) {
      return { ok: false, reason: e.message };
    }
    if (!res.ok) return { ok: false, reason: res.reason };

    const session = pickOpenProjectSession(res.sessions, cwd);
    if (session?.windowId && getWindowById(session.windowId)) {
      if (!(await focusTerminalWindow(session.windowId, mark))) {
        return { ok: false, action: 'focus', reason: 'window is not on screen', sessionId: session.id };
      }
      return { ok: true, action: 'focus', sessionId: session.id };
    }

    const byTitle = findOpenTerminalByTitle(sessionName);
    mark('by-title');
    if (byTitle) {
      if (!(await focusTerminalWindow(byTitle.id, mark))) {
        return { ok: false, action: 'focus-title', reason: 'window is not on screen' };
      }
      return { ok: true, action: 'focus-title', sessionName };
    }
  }

  const cfg = deps.cfg ?? getClaudeWtConfig();
  // Судим по launchNew, а не по launch: отсюда и собирается команда ниже, и
  // старость чужого блока (`launch`, крэш-восстановление) её не касается —
  // полумигрированный конфиг иначе давал либо удвоенные аргументы, либо
  // ложный отказ (см. isLegacyLaunch).
  const { chosen, message } = chooseTerminal(terminal, cfg, 'launchNew');
  if (message) console.error(message);
  const effectiveProfile = profile ?? profileForTerminal(cwd, chosen.name, cfg);
  // Id новой сессии придумывается здесь, а не claude: с ним (шаблон передаёт
  // его в `claude --session-id`) окно после обрыва ssh возвращается в эту же
  // беседу, а не заводит пустую тёзку. Шаблон без {sessionId} id не передаёт —
  // тогда и переподключения нет (см. planWtLaunch).
  // Шаблона под промпт нет — отказ вслух, а не сессия без промпта: человек
  // написал текст и ждёт, что агент его получит.
  // С моделью и effort — то же: отказ вслух, а не сессия с умолчаниями.
  const flags = [model && `model ${model}`, effort && `effort ${effort}`].filter(Boolean).join(', ');
  const launchNew = promptB64 ? promptLaunch(cfg, model, effort)
    : flags ? modelLaunch(cfg, model, effort) : cfg.launchNew;
  if (!launchNew) {
    return {
      ok: false,
      reason: promptB64
        ? flags
          ? `${flags} with a prompt needs claudeWt.launchNew with a $SHELL -ic '… claude …' script and no claudeWt.launchPrompt`
          : "claudeWt.launchNew has no $SHELL -ic '… claude …' script to carry a prompt; set claudeWt.launchPrompt"
        : `claudeWt.launchNew has no $SHELL -ic '… claude …' script to carry ${flags}`,
    };
  }
  // Отмечать можно только тот id, который получит claude: без `{sessionId}` в
  // шаблоне отметка легла бы на несуществующую сессию.
  if (background && (typeof markBackground !== 'function' || !launchNew.args?.some(a => String(a).includes('{sessionId}')))) {
    return {
      ok: false,
      reason: typeof markBackground !== 'function'
        ? 'background: этот процесс не ведёт отметки скрытых сессий'
        : 'claudeWt.launchNew has no {sessionId}: a background session cannot be tracked',
    };
  }
  const sessionId = randomUUID();
  const { command, args } = planLaunchNew({
    launchNew,
    cwd,
    name: sessionName,
    sessionId,
    promptB64,
    profile: effectiveProfile,
    terminal: chosen.entry,
    retry: cfg.launch,
  });
  if (!command) {
    return { ok: false, reason: 'claudeWt: no terminal named by the request or the config' };
  }
  mark('plan');
  // Список окон снимается до запуска: после него новое окно уже не отличить.
  // Нужен он только курсорной дороге — см. ниже, — и на обычной не стоит ни
  // одного вызова в нативный модуль.
  const known = cursor || background ? new Set(listWindows().map(w => w.id)) : null;
  const prevActive = background ? activeId() : 0;
  const hidden = background ? markBackground(sessionId, sessionName) : null;
  let pid;
  try {
    pid = spawnTerminal(spawnProcess, command, args, background && cfg);
  } catch (e) {
    hidden?.drop();
    return { ok: false, action: 'spawn', reason: e.message };
  }
  mark('spawn');
  // Хвостом, а не до ответа: окно появится через секунды, а просьба должна
  // вернуться сразу — её ждёт обработчик MQTT, который пишет в журнал исход.
  // `.catch()` обязателен: необработанное отклонение в node 22 роняет процесс
  // целиком, а в нём же живут экспорт в Home Assistant и сторож демона.
  //
  // **Своё окно опознаётся по-разному, и с курсором — только по hwnd.**
  // Обычная дорога ищет окно по заголовку, и это верно, когда за ним стоит
  // слот: заголовок называет сессию, а слот заведён на неё же. Но заголовок
  // новой сессии ставит `claude -n` уже на той стороне ssh, и пятнадцати
  // секунд ожидания ему хватает не всегда — замерено на popstas-pc
  // 2026-08-20: `window:not-found +15418ms` при том, что новый hwnd появился
  // через три секунды (его в тот же миг подобрал автопостановщик). Просьба про
  // курсор от этого не срабатывала вовсе, и выглядело это невключённой галкой.
  //
  // «Окно, которого не было до запуска» — признак точный и мгновенный, тот же,
  // которым живёт `resumeClaudeSession`. Слот на этой дороге не спрашивается, и
  // это не потеря: курсор и так главнее слота (см. `cursorRule`).
  const tail = background
    ? minimizeNew(known, { prevActive, pid }).then(hwnd => hwnd && hidden?.attach(hwnd))
    : cursor
      ? focusNew(known, { ...deps, mark, cursor, defaultZone: true })
      : focusByTitle(sessionName, { mark });
  tail.catch((e) => {
    console.error(`[claude-wt] failed to focus ${sessionName}: ${e.message}`);
  });
  return { ok: true, action: 'spawn', cwd, name: sessionName, sessionName };
}

// `placeSpawnedWindow` — в экспорте ради сторожа, по той же причине, что и
// постановка по курсору: назначенный слотом рабочий стол виден только глазами
// и только на машине, где столов больше одного.
export { findOpenTerminalByTitle, openClaudeProject, resumeClaudeSession, openAgentInDir, openShellInDir, focusSpawnedWindow, focusNewTerminalWindow, focusTerminalWindow, placeSpawnedWindow };
