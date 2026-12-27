/** Pure helper functions for the claude-wt daemon. No external I/O. */

import { normalizeProjects, normalizeBadges, normalizeVendorBadges, normalizeCommands } from './project-helpers.js';
import { upsertSlot } from './state-helpers.js';
import { normalizeTerminals } from './terminal-helpers.js';
import { normalizeDefaultZones, normalizeHeadZones, normalizeChildPlacement } from './head-zones-helpers.js';
import { normalizeChildCwdRoot } from './session-new-helpers.js';
import { normalizeDockMenu } from './dock/menu.js';
import { STALE_HOURS, COMPACT_STALE_MINUTES, staleHoursOf, compactStaleMinutesOf } from './dashboard/dimmed.js';
import { CACHE_RED_MIN, cacheRedMinOf } from './cache-red-helpers.js';

const CLAUDE_WT_DEFAULTS = {
  enabled: true,
  interval: 1000,
  stableTicks: 2,
  // Пауза между появлением окна новой сессии и фокусом на нём. Ноль — ждать
  // нечего: к моменту, когда окно нашлось по заголовку, терминал нарисован, а
  // место и фокус выдаются здесь же. Ручка оставлена на случай, если терминал
  // на чьей-то машине переставляет себя после запуска. Подробности — у
  // PLACEMENT_SETTLE_MS в project.js.
  focusSettleMs: 0,
  sessionsFile: '',
  statePath: '',
  // Опубликованный файл окон: у какой сессии открыто окно, на каком столе и на
  // какой машине. Читает его ccfzf на стороне агента, чтобы дописать пометку в
  // свой список сессий. Пусто — не писать: добавка необязательная, и молчание
  // здесь законный режим работы, а не поломка.
  windowsFile: '',
  // Каталог, куда хук wt-progress.sh на стороне агента пишет <id>.state.json.
  // Пусто — состояний нет и кружок в пикере остаётся двухцветным.
  progressDir: '',
  desktop: true,
  debug: false,
  profile: '',
  // Какой терминал открывать, когда просьба его не назвала.
  terminal: 'wt',
  // Реестр терминалов: имя → чем открывать. Умолчания — в terminal-helpers.js.
  terminals: {},
  // Чьи окна считать окнами терминала. Пусто — встроенный список.
  terminalExecutables: [],
  projects: [],
  // Умолчание терминала выражено один раз, реестром (`terminal` →
  // `TERMINAL_DEFAULTS`); здесь его нет намеренно — назвавший `command` сам
  // конфиг тем самым помечает себя старым (см. isLegacyLaunch), и реестр в
  // нём перестаёт действовать.
  launch: { args: [] },
  // Fresh session in a project folder (project hotkeys). Placeholders: {cwd}, {name}.
  launchNew: { args: [] },
  // Новая сессия с первым промптом (просьба `terminal-prompt` из пикера).
  // Пусто — шаблон выводится из `launchNew` (`promptLaunch` в
  // project-helpers.js). Placeholders: те же, что у launchNew, и {promptB64}.
  launchPrompt: { args: [] },
  // Новый codex в каталоге («Открыть в codex» пикера, просьба
  // `claude-codex-new`). Пусто — шаблон выводится из `launch`
  // (`agentLaunch` в project-helpers.js). Placeholder: {cwd}.
  launchCodex: { args: [] },
  // Новый Antigravity CLI (agy) в каталоге («Open in Antigravity» пикера,
  // просьба `claude-agy-new`). Пусто — шаблон выводится из `launch`
  // (`agentLaunch` в project-helpers.js). Placeholder: {cwd}.
  launchAgy: { args: [] },
  launchShell: { args: [] },
  // Сессия на входящий файл из inbox'а (`inboxes`, у telegram — `name: telegram`). Свой шаблон рядом с
  // launchNew, а не он сам: удалённая команда другая — скрипт vault вместо
  // голого `claude -n`. Placeholders: {cwd}, {script}, {file}, {name}.
  launchInbox: { args: [] },
  // Тот же входящий файл, но одной командой `claude-wt inbox open` вместо
  // скрипта vault'а: у inbox'а с `skill` вместо `script`. Placeholders: {cwd},
  // {profileB64} и {specB64} — base64-JSON spec v1 (`inbox-spec-helpers.js`).
  // Пусто — такой inbox не открывает окон, в журнале причина.
  launchInboxSpec: { args: [] },
  // Окно новой сессии по просьбе head-session (`POST /claude-wt/session-new`).
  // Удалённая команда — обёртка `~/bin/claude-wt-new` на pc-virt, ей уходят
  // {cwd} {name} {sessionId} {promptFile} {permissionMode} {head} {headId}
  // позиционными аргументами. Пусто — маршрут отвечает 500.
  launchSession: { args: [] },
  // Наблюдатели входящих: новый *.md в `dir` — новое окно с сессией. Выключены
  // по умолчанию; живут в процессе службы (`src/mqtt/telegram-inbox.js`). Элемент
  // — карта с `name` (латиница: `telegram`, `email`): журнал `[inbox:<name>]`,
  // файл состояния `<name>-inbox.json`, приставка сессии `tg` у telegram.
  // `dir` — путь этой машины, `cwd` и `fileDir` — пути той стороны ssh: друг из
  // друга они не выводятся. Умолчаний у элементов нет (`normalizeInboxConfig`):
  // нужен `script` или `skill`.
  inboxes: [],
  // Inbox-сессии скрыты: окно свёрнуто, кнопки на панели задач нет, пока сессия
  // не спросит или не закончит. `background` у элемента `inboxes` сильнее.
  inboxBackground: true,
  // Скрытая сессия в WezTerm стартует невидимой; false — окно мелькает и сворачивается.
  backgroundHiddenStart: true,
  restore: { auto: false, windowTimeoutMs: 30000, launchDelayMs: 2000, settleMs: 500 },
  snapshots: { enabled: true, path: '', debounceMs: 60000, keep: 20 },
  // Основные зоны мониторов для окон head и его детей: номер монитора
  // FancyZones (нумерация кода, как у tileZones) → пара зон. Пусто — окна
  // детей ставятся как раньше (курсор или слот).
  headZones: {},
  // Зона нового окна сессии, по одной на монитор: `[{monitor, position}]`,
  // нумерация как у tileZones. Пусто — окно ставится как раньше (default-zone.js).
  defaultZones: [],
  // Как ставить ребёнка head без явной зоны: stack | free | deck.
  childPlacement: 'stack',
  // Корень каталогов детей head на стороне ssh (pc-virt): ребёнок head может
  // открыться в любом его подкаталоге, если проект head в projects или тоже
  // под корнем. Пусто — ребёнок только из projects, как раньше.
  childCwdRoot: '',
  // Иконки окон claude (src/mqtt/window-icons.js): окно сессии — иконка её
  // проекта (projects[].icon), иначе иконка профиля wt проекта из `profiles`.
  // Окно head — та же иконка проекта и значок `head` в углу кнопки на панели
  // задач (`headMode: badge`) или значок head вместо иконки (`icon`).
  // Относительные пути — от корня репозитория. `head` пусто — встроенный
  // icons/head-badge.ico. `headsDir` пусто — каталог меток head
  // рядом с sessionsFile (`.ccfzf/heads`). Выключается `enabled: false`.
  // Встроенная карта профилей пуста: иконки проектов — чужие логотипы и
  // личные картинки, в публичный репозиторий они не кладутся; пути к ним
  // задаёт живой конфиг машины.
  // Выключатели поведения. `localSource` — трекер ведёт ещё и сессии,
  // запущенные на этой машине: индекс читается и из местного дампа ccfzf
  // (`~/.ccfzf.sessions.json`, его пишет пикер этой машины), а файл окон
  // кладётся ещё и в местный `~/.ccfzf/windows/<имя windowsFile>`, откуда
  // его читает местный агрегатор. Половинки по отдельности бессмысленны,
  // поэтому выключатель один. Умолчание — выключено: включение меняет живую
  // картину машины (местные сессии получают слоты).
  features: { localSource: false },
  // Команды на клавишах ответов доски StreamDock, когда у сессии нет вопросов
  // (src/claude-wt/dock/answers.js): `[{label, text}]`. `projects[].commands`
  // идут перед ними. Пусто — команд нет.
  dockCommands: [],
  // Меню «ещё…» доски (src/claude-wt/dock/menu.js): через сколько мс без
  // нажатия вернуться на главный экран, карта путей для `explorer` и `zed`
  // (каталог pc-virt → сетевой диск), путь к Zed.exe (пусто — где его ставит
  // установщик) и хост для Zed по ssh (`ssh://host/<cwd>` вместо диска).
  // Без `pathMap` клавиши `explorer` и `zed` пустые.
  dockMenu: { timeoutMs: 10000, pathMap: { remote: '', local: '' }, zed: '', zedSshHost: '' },
  // Комбинация диктовки после ответа, вставленного удержанием клавиши ответа
  // доски (src/claude-wt/dock/answers.js): `ctrl+space`, `win+h`… Пусто —
  // удержание работает как короткое нажатие.
  dockDictation: 'ctrl+space',
  // HTTP-дашборд агентов (src/claude-wt/dashboard/): блок сессии, молчащей
  // `staleHours` часов и дольше, гаснет — как строка пикера со `stale`.
  // Свёрнутое окно гаснет всегда. Не число или не больше нуля — умолчание.
  dashboard: { staleHours: STALE_HOURS, compactStaleMinutes: COMPACT_STALE_MINUTES },
  // За сколько минут до остывания кеша промпта (час) карточка доски и
  // дашборда краснеет (cache-red-helpers.js). 0 — не красить, 0…59.
  cacheRedMin: CACHE_RED_MIN,
  // Озвучка вопросов (`claude-wt say` → /claude-wt/say, src/commands/say-commands.js):
  // голоса запасного синтеза SAPI — цепочки через запятую, ищутся подстрокой.
  say: { enabled: true, ruVoices: 'Irina', enVoices: 'Zira' },
  windowIcons: {
    enabled: true,
    headsDir: '',
    head: '',
    headMode: 'badge',
    // Папка иконок для claude-wt window icon/badge (только .ico, плоско).
    dir: '',
    profiles: {},
    badges: [],
    // Значок по вендору агента (`vendor` дампа): {codex: '<путь .ico>'}.
    vendorBadges: {},
  },
};

/** Шаблон запуска: умолчание (со своей копией `args`), поверх — блок из конфига. */
const launchBlock = (cfg, key) => ({
  ...CLAUDE_WT_DEFAULTS[key], args: [...CLAUDE_WT_DEFAULTS[key].args], ...(cfg[key] ?? {}),
});

/** Deep-ish merge: launch / launchNew / launchPrompt / launchCodex / launchAgy / launchShell / launchInbox / launchInboxSpec / launchSession / restore / snapshots / say / features / windowIcons merged key by key. */
function mergeClaudeWtConfig(raw) {
  const cfg = raw ?? {};
  return {
    ...CLAUDE_WT_DEFAULTS,
    ...cfg,
    terminals: normalizeTerminals(cfg.terminals),
    projects: normalizeProjects(cfg.projects ?? CLAUDE_WT_DEFAULTS.projects),
    launch: launchBlock(cfg, 'launch'),
    launchNew: launchBlock(cfg, 'launchNew'),
    launchPrompt: launchBlock(cfg, 'launchPrompt'),
    launchCodex: launchBlock(cfg, 'launchCodex'),
    launchAgy: launchBlock(cfg, 'launchAgy'),
    launchShell: launchBlock(cfg, 'launchShell'),
    launchInbox: launchBlock(cfg, 'launchInbox'),
    launchInboxSpec: launchBlock(cfg, 'launchInboxSpec'),
    launchSession: launchBlock(cfg, 'launchSession'),
    restore: { ...CLAUDE_WT_DEFAULTS.restore, ...(cfg.restore ?? {}) },
    snapshots: { ...CLAUDE_WT_DEFAULTS.snapshots, ...(cfg.snapshots ?? {}) },
    say: { ...CLAUDE_WT_DEFAULTS.say, ...(cfg.say ?? {}) },
    features: { localSource: cfg.features?.localSource === true },
    dockCommands: normalizeCommands(cfg.dockCommands),
    dockMenu: normalizeDockMenu(cfg.dockMenu),
    dockDictation: typeof cfg.dockDictation === 'string' ? cfg.dockDictation.trim() : CLAUDE_WT_DEFAULTS.dockDictation,
    dashboard: {
      staleHours: staleHoursOf(cfg.dashboard?.staleHours),
      compactStaleMinutes: compactStaleMinutesOf(cfg.dashboard?.compactStaleMinutes),
    },
    cacheRedMin: cacheRedMinOf(cfg.cacheRedMin),
    windowIcons: {
      ...CLAUDE_WT_DEFAULTS.windowIcons,
      ...(cfg.windowIcons ?? {}),
      // Карта профилей дополняет умолчания, а не заменяет: свой профиль в
      // конфиге не должен стирать встроенные.
      profiles: { ...CLAUDE_WT_DEFAULTS.windowIcons.profiles, ...(cfg.windowIcons?.profiles ?? {}) },
      // Общие значки по заголовку окна для всех сессий (решение Стаса 26.11):
      // `^co-` — значок coord поверх значка head.
      badges: normalizeBadges(cfg.windowIcons?.badges),
      // Значок по вендору агента (решение head 03.12), выше общих правил.
      vendorBadges: normalizeVendorBadges(cfg.windowIcons?.vendorBadges),
    },
    terminalExecutables: normalizeTerminalExecutables(cfg.terminalExecutables),
    ...headZonesFrom(cfg),
  };
}

/**
 * headZones нормализуются здесь, один раз на чтение конфига: читателей у них
 * трое (трекер, session-new, раскладка группы), и разбирать их каждому — три
 * места, где разбор разойдётся. Причины отказа едут рядом, полем
 * `headZonesProblems`: писать их в журнал умеет только тот, у кого журнал есть.
 */
function headZonesFrom(cfg) {
  const { zones, problems } = normalizeHeadZones(cfg.headZones);
  const defaults = normalizeDefaultZones(cfg.defaultZones);
  return {
    defaultZones: defaults.zones,
    defaultZonesProblems: defaults.problems,
    headZones: zones,
    headZonesProblems: problems,
    childPlacement: normalizeChildPlacement(cfg.childPlacement),
    childCwdRoot: normalizeChildCwdRoot(cfg.childCwdRoot),
  };
}

// Терминалы, чьи окна трекер опознаёт по умолчанию. Список, а не регулярка по
// одному имени: терминалов теперь два, и оба обязаны опознаваться.
const TERMINAL_EXECUTABLES = ['WindowsTerminal.exe', 'wezterm-gui.exe'];

/**
 * Список исполняемых терминала из конфига — тем же приёмом, что у соседнего
 * normalizeTerminals: разбор поэлементный, а не проверка длины целиком.
 * Мусорная запись (не строка или пустая после `trim`) отбрасывается сама, не
 * выключая остальные, — иначе одна опечатка в конфиге гасила бы узнавание
 * обоих встроенных терминалов разом. Пустой список после отсева — то же, что
 * пустой массив или не-массив: откат на встроенный.
 */
function normalizeTerminalExecutables(raw) {
  if (!Array.isArray(raw)) return [...TERMINAL_EXECUTABLES];
  const out = raw.filter(v => typeof v === 'string' && v.trim()).map(v => v.trim());
  return out.length ? out : [...TERMINAL_EXECUTABLES];
}

/**
 * Окно терминала — по имени исполняемого файла.
 *
 * Список, а не регулярка по одному имени: терминалов теперь два, и оба обязаны
 * опознаваться. Не опознанное окно трекер терминалом не считает вовсе — сессия
 * откроется, но пропадёт из списка: ни пометки окна, ни фокуса, ни привязки.
 * Сверяется имя целиком, поэтому `WindowsTerminalHelper.exe` мимо.
 */
function isTerminalPath(path, executables = TERMINAL_EXECUTABLES) {
  const name = String(path ?? '').split(/[\\/]/).pop() ?? '';
  if (!name) return false;
  return executables.some(exe => exe.toLowerCase() === name.toLowerCase());
}

/**
 * Как зовут терминал этого окна — имя файла, без каталога.
 *
 * Уезжает в опубликованный файл окон (`buildWindowsFile`), а оттуда читателю:
 * пикер различает по нему терминалы в строке поимённо. Одной пометки «окно
 * есть» на это не хватает — на этой машине рядом живут Windows Terminal и
 * WezTerm, и вопрос человека к строке как раз «какой из них».
 *
 * Путь целиком не едет намеренно: он называет каталог установки этой машины —
 * читателю бесполезный, а в чужом списке лишний. Регистр не трогается: имя
 * файла — то, что написал установщик, и приведи мы его к нижнему, читатель
 * показал бы `windowsterminal.exe`.
 *
 * Разбор пути тот же, что у `isTerminalPath` рядом, и это не совпадение: оба
 * отвечают на вопрос про имя файла, а не опознанное там окно сюда и не
 * попадёт.
 */
function terminalAppName(path) {
  return String(path ?? '').split(/[\\/]/).pop() ?? '';
}

/**
 * Virtual desktop moves that step() cannot express.
 *
 * `desktop` rides along on a move action, and step() suppresses the action when
 * the window already sits at its remembered position — so a window that is in
 * the right place but on the wrong desktop would never come back. This fills
 * that hole for windows that were bound to a session on *this* tick and got no
 * action of their own.
 *
 * A binding only counts as entering a session when the window had a settled
 * title before it. On a daemon restart every open window goes from "no settled
 * title yet" straight to its session on the second tick, and hauling them all
 * across virtual desktops is not what restarting a position tracker should do —
 * checking merely that the window existed last tick is not enough, because on
 * a restart it did.
 *
 * A window placed on purpose (`byHand`, see step()) stays put: the person chose
 * where it is, desktop included.
 */
function desktopOnlyActions({ prevWindows = [], nextWindows = [], slots = {}, actions = [] }) {
  const prev = new Map(prevWindows.map(w => [w.id, w]));
  const moving = new Set(actions.map(a => a.windowId));
  const out = [];
  for (const w of nextWindows) {
    if (!w.sessionId || w.byHand || moving.has(w.id)) continue;
    const was = prev.get(w.id);
    if (!was || !was.stableTitle || was.sessionId === w.sessionId) continue;
    const desktop = slots[w.sessionId]?.desktop;
    if (desktop == null) continue;
    out.push({ windowId: w.id, desktop });
  }
  return out;
}

const LAST_SEEN_STEP_SEC = 60;

/**
 * What the state file is actually for, minus the clock. `updated` ticks every
 * second, so comparing whole states would defeat the write deduplication it was
 * written for and put a file write on every tick.
 *
 * `lastSeen` — тоже часы: у открытого окна он растёт каждый тик. В отпечатке он
 * округлён до LAST_SEEN_STEP_SEC, так что на диске отстаёт не больше этого; в
 * памяти демона и в файле окон он точный. Всё остальное пишется тем же тиком.
 */
function layoutFingerprint(state) {
  return JSON.stringify(
    { slots: state?.slots ?? {}, marks: state?.marks ?? {}, lastLayout: state?.lastLayout ?? [] },
    (key, value) => (key === 'lastSeen' ? Math.floor(value / LAST_SEEN_STEP_SEC) : value),
  );
}

/**
 * Сессия, чьё окно только что вышло на передний план.
 *
 * Считается только переход. Пока окно остаётся впереди, отметка не обновляется:
 * иначе состояние переписывалось бы на диск каждую секунду всё время, что окно
 * висит активным — а `layoutFingerprint()` включает слоты целиком, так что
 * каждая такая отметка означала бы запись файла.
 *
 * Фокус читается в демоне, а не в менеджере сессий, потому что переключиться на
 * окно можно и руками — Alt+Tab, клик по таскбару, — и такой просмотр ничем не
 * отличается от перехода через пикер.
 */
function focusedSessionIds({ activeWindowId, prevActiveWindowId, windows = [], slots = {} }) {
  if (!activeWindowId || activeWindowId === prevActiveWindowId) return [];
  const sessionId = windows.find(w => w.id === activeWindowId)?.sessionId;
  if (!sessionId) return [];
  return sameTitleSessionIds(slots, sessionId);
}

/**
 * Окно, у которого пора перечитать номер виртуального стола.
 *
 * Стол слот получал ровно один раз, на привязке — чтение спавнит
 * VirtualDesktop11.exe, и в горячем цикле ему не место, — а дальше навязывался
 * окну при каждой смене заголовка и перепривязке (см. desktopOnlyActions) и
 * ещё и переезжал в слот следующей сессии того же окна. Позицию демон при этом
 * переучивает каждый тик. Из-за этой несимметричности ручной перенос окна на
 * другой стол не значил ничего: 2026-08-12 сессия `home` возвращалась на стол
 * «work» через минуту после того, как её уносили на «home», — номер в слоте
 * помнил единственную привязку, случившуюся когда-то на чужом столе.
 *
 * Переход фокуса — и редкое событие (одно чтение на переход, не на тик), и
 * точный момент, когда человек показал, где окну быть: чтобы дать окну фокус,
 * его сначала надо увидеть.
 *
 * Близнецам по заголовку номер не раздаётся, в отличие от отметки «просмотрено»:
 * два окна с одним названием законно живут на разных столах (у `ExpertizeMe`
 * так и есть), и чужой номер затёр бы их собственный.
 */
function desktopRelearnTarget({ activeWindowId, prevActiveWindowId, windows = [], slots = {} }) {
  if (!activeWindowId || activeWindowId === prevActiveWindowId) return null;
  const win = windows.find(w => w.id === activeWindowId);
  if (!win?.sessionId) return null;
  // Стол ещё не читали — это работа bindings, и второе чтение на том же тике
  // ничего не добавит.
  if (slots?.[win.sessionId]?.desktop == null) return null;
  return { windowId: win.id, sessionId: win.sessionId };
}

/**
 * Сколько после старта демона переносы не считаются поводом сменить стол.
 *
 * На перезапуске prevWindows пуст, и каждое открытое окно за пару тиков
 * привязывается заново — часть при этом уезжает на свой стол. Уводить за ними
 * вид означало бы, что деплой или перезапуск трея молча выбрасывает человека на
 * чужой рабочий стол. Десяти секунд хватает на всю стартовую волну: заголовок
 * устаканивается за stableTicks (2 тика по секунде).
 */
const FOLLOW_GRACE_MS = 10000;

/**
 * Стол, на который нужно уйти вслед за уехавшим окном.
 *
 * Окно новой сессии открывается на том столе, где человек сейчас, а слот может
 * помнить другой — и демон честно уносит окно туда. Со стороны человека это
 * выглядит как исчезновение: окно открыли, оно мигнуло и пропало.
 *
 * Идём только за окном, которое в этот момент было передним, то есть за тем, с
 * которым человек работает. Фоновое окно, уносимое на свой стол, вида не
 * трогает — иначе чужая перепривязка выдёргивала бы человека с его стола.
 *
 * **`moves` обязан нести состоявшиеся переезды, а не намерения.** Здесь стояло,
 * что переключение туда, где переднее окно и так стояло, — безобидный холостой
 * вызов; это неверно, и на этом убеждении держался баг. Правило со столом
 * ставится почти на каждый перенос координат, а `placeWindow()` стол при
 * совпадении молча пропускает, — значит, «холостой» случай был не краем, а
 * обычным ходом дел. Каждый такой `switch:N` запускает `VirtualDesktop11.exe`
 * и рисует человеку поверх экрана табличку с именем стола: 2026-08-27 на одно
 * открытие сессии их пришлось две, в 01:20:47 и в 01:21:12, и десктоп при этом
 * не менялся ни разу. Отбор переехавших — на зовущем (`movedDesktop`).
 */
function desktopFollowTarget({ moves = [], activeWindowId, startedAt = 0, nowMs = 0 }) {
  if (!activeWindowId) return null;
  if (startedAt && nowMs - startedAt < FOLLOW_GRACE_MS) return null;
  const mine = moves.filter(m => m.windowId === activeWindowId && m.desktop);
  return mine.length ? mine[mine.length - 1].desktop : null;
}

/**
 * Ответ GetWindowDesktopNumber → номер стола, как его хранит слот (1-based).
 *
 * Неудачное чтение обязано остаться неудачным: vd11Command отдаёт undefined на
 * невыпарсенный вывод и null на stderr, и `Number(null) + 1` — это 1, готовый
 * молча уехать в слот вместо настоящего номера.
 */
function relearnedDesktop(raw) {
  if (raw === undefined || raw === null || raw === '') return null;
  const num = Number(raw);
  return Number.isFinite(num) ? num + 1 : null;
}

/**
 * Сколько держится пометка «следующий фокус не считать». Пикер — окно поверх, и
 * на Esc фокус возвращается тому окну, из которого пришли: без этого только что
 * поставленная пометка гасла бы через секунду после закрытия списка. Пятнадцать
 * секунд хватает, чтобы дочитать список и закрыть его; дольше держать нельзя —
 * запись переживёт настоящий, осознанный переход в окно.
 */
const FOCUS_SUPPRESS_MS = 15000;

/**
 * Слоты, которые делят с этим первый заголовок.
 *
 * Одна и та же работа, переоткрытая заново, оставляет слот на каждый id, но
 * окно с таким названием на экране одно. Всё, что делает фокус или пометка,
 * должно относиться ко всем близнецам сразу — иначе в списке горит один, а
 * гаснет другой.
 */
function sameTitleSessionIds(slots, sessionId) {
  const title = slots?.[sessionId]?.titles?.[0];
  if (!title) return [sessionId];
  const sameTitle = Object.keys(slots).filter(id => slots[id]?.titles?.[0] === title);
  return sameTitle.includes(sessionId) ? sameTitle : [sessionId, ...sameTitle];
}

/**
 * Какую метку фокуса писать, чтобы сессия снова стала непрочитанной.
 *
 * Секунда до записи агента, а не ноль: `seenSinceUpdate()` сравнивает эти два
 * числа и вернёт `false` в обоих случаях, но ноль выкидывает слот из порядка
 * `project-helpers.js`, по которому хоткей проекта выбирает последнюю сессию.
 * Пометка непрочитанным не должна перекладывать Ctrl+F11.
 */
function unreadFocusedAt(updated) {
  return updated > 0 ? updated - 1 : 0;
}

/** Поставить пометку «пропустить следующий фокус» на каждый id. */
function suppressFocus(marks, ids, nowMs) {
  const next = { ...marks };
  for (const id of ids) next[id] = nowMs + FOCUS_SUPPRESS_MS;
  return next;
}

/**
 * Отсеять из пойманного фокуса то, что только что пометили непрочитанным.
 *
 * Пометка одноразовая и сгорает при первом же переходе: второй раз подряд в то
 * же окно человек заходит уже осознанно, и это настоящий просмотр. Просроченные
 * записи выбрасываются здесь же — отдельной чистки нет, потому что эта функция
 * вызывается каждый тик.
 */
function applyFocusSuppression({ marks = {}, ids = [], nowMs }) {
  const nextMarks = {};
  for (const [id, until] of Object.entries(marks)) {
    if (until > nowMs && !ids.includes(id)) nextMarks[id] = until;
  }
  return {
    ids: ids.filter(id => !((marks[id] ?? 0) > nowMs)),
    marks: nextMarks,
  };
}

/**
 * Наложить пометки на состояние: → новое состояние.
 *
 * Пометка, пришедшая посреди тика, иначе потерялась бы: она правит прежнее
 * состояние, а тик заменяет его целиком своим — see markSession() и
 * claudeWtTick() в index.js. У сессии без слота (окно свёрнуто с рождения)
 * пометка ложится в `marks`; когда слот заводится, отметка переезжает в него
 * здесь же, а свежая пометка ложится поверх.
 *
 * Пометка — пара `{focusedAt, unreadAt}` (см. sessionMark): «непросмотрено»
 * откатывает `focusedAt` и ставит `unreadAt`, «просмотрено» ставит
 * `focusedAt` и снимает `unreadAt`. Ложатся обе половины разом — по
 * отдельности одна перебила бы смысл другой.
 */
function applyPendingUnread(state, pending = {}) {
  const slots = { ...state.slots };
  const marks = { ...state.marks };
  for (const [id, { focusedAt, unreadAt }] of Object.entries(marks)) {
    if (!slots[id]) continue;
    slots[id] = upsertSlot(slots[id], { focusedAt: Math.max(focusedAt, slots[id].focusedAt ?? 0), unreadAt });
    delete marks[id];
  }
  for (const [id, { focusedAt, unreadAt }] of Object.entries(pending)) {
    if (slots[id]) slots[id] = upsertSlot(slots[id], { focusedAt, unreadAt });
    else marks[id] = { focusedAt, unreadAt };
  }
  return { ...state, slots, marks };
}

/**
 * Что положить в слот по явной отметке человека или агента. Секунды, как
 * `focusedAt`.
 *
 * - `unread`: `focusedAt` откатывается на секунду до записи агента
 *   (`unreadFocusedAt`) — по нему гаснут панель, HA и читатель прежней
 *   версии, — а `unreadAt` ставится «сейчас»: у пикера своя отметка взгляда в
 *   seen.json, и одного отката она не перебивает. Без записи агента — `null`:
 *   гасить нечего.
 * - `seen`: `focusedAt` «сейчас», `unreadAt` снят. Окно при этом никто не
 *   поднимает — это только отметка (решение head 22.11).
 */
function sessionMark(kind, { updated = 0, nowSec } = {}) {
  if (kind === 'seen') return { focusedAt: nowSec, unreadAt: 0 };
  if (kind !== 'unread' || !(updated > 0)) return null;
  return { focusedAt: unreadFocusedAt(updated), unreadAt: nowSec };
}

/** Settled titles of terminal windows that could not be attributed to a session. */
function unresolvedTitles(nextWindows) {
  return [...new Set(nextWindows.filter(w => w.stableTitle && !w.sessionId).map(w => w.stableTitle))];
}

/**
 * Спрос на внеочередное чтение индекса — и только на НОВЫЙ непривязанный
 * заголовок, а не на любой.
 *
 * `unresolvedTitles` сам по себе признак постоянный: окно терминала, сессией
 * Claude не являющееся (обычный PowerShell во вкладке Windows Terminal),
 * непривязанным останется навсегда. Спрос по нему держал бы срок годности
 * кэша отменённым насовсем, и дамп читался бы с сетевого диска каждую
 * секунду вместо раза в пятнадцать — то есть вдвое хуже варианта, который
 * спека измерила и отвергла.
 *
 * Свежую сессию это не пропускает: заголовок у её окна новый, значит спрос
 * поднимется на тот тик, когда окно появилось. А если дамп о ней ещё не
 * знает, перечитает его первая же смена mtime — она и так в ключе кэша.
 */
function indexWanted(nextWindows, seenUnresolved) {
  const titles = unresolvedTitles(nextWindows);
  return { wanted: titles.some(t => !seenUnresolved.has(t)), seen: new Set(titles) };
}

// Минута молчания при тике раз в секунду — это не флуктуация, а поломка.
const TICK_SILENCE_MS = 60000;
// Столько демону дают на первый успешный тик после старта: maybeRestoreOnStart()
// и первый разбор дампа с сетевого диска занимают заметно больше одного тика.
const TICK_GRACE_MS = 60000;

function emptyTickStats() {
  return { lastTickAt: 0, tickFailures: 0, lastTickError: '' };
}

/**
 * Учёт одного тика.
 *
 * Отметка времени двигается только на успехе — то есть когда тик дошёл до
 * записи состояния. Упавший тик её не трогает: иначе демон, падающий каждую
 * секунду, выглядел бы здоровее всех.
 */
function recordTick(stats, { ok, error, nowMs }) {
  if (ok) return { lastTickAt: nowMs, tickFailures: 0, lastTickError: '' };
  return {
    lastTickAt: stats.lastTickAt,
    tickFailures: stats.tickFailures + 1,
    lastTickError: error || 'unknown error',
  };
}

/**
 * Здоров ли демон, по данным, которые он о себе отдаёт.
 *
 * Различает три беды, и это существенно: «интервал не заведён» лечится
 * перезапуском, «тиков не было ни одного» указывает на падение в первом же
 * проходе, «тики были, но давно» — на то, что что-то сломалось по дороге.
 */
function claudeWtHealth({ running, lastTickAt, startedAt, nowMs, silenceMs, graceMs }) {
  // Ноль, а не nowMs - startedAt: остановленный демон обнуляет startedAt, и
  // разница с началом эпохи выливалась в «последний тик 1785000000s назад».
  // Возраста у незапущенного демона нет, и сторож этот кусок строки опускает.
  if (!running) return { healthy: false, reason: 'not running', ageMs: 0 };
  if (!lastTickAt) {
    const ageMs = nowMs - startedAt;
    return ageMs < graceMs
      ? { healthy: true, reason: 'starting', ageMs }
      : { healthy: false, reason: 'no ticks', ageMs };
  }
  const ageMs = nowMs - lastTickAt;
  return ageMs > silenceMs
    ? { healthy: false, reason: 'stale', ageMs }
    : { healthy: true, reason: 'ok', ageMs };
}

/**
 * Отстал ли тик от текущего поколения демона.
 *
 * Сторож поднимает демона заново ровно тогда, когда тик вероятнее всего завис:
 * в `placeWindowByConfig()` или в `GetWindowDesktopNumber()`, который спавнит
 * exe. Обещание такого тика переживает `startClaudeWt()`, и, досчитавшись, оно
 * запишет дореcтартовый снимок поверх файла нового поколения, а его `.then`
 * отметит успешный тик в счётчиках нового — то есть хронически висящий тик
 * бесконечно обновлял бы `lastTickAt`, и сторож не сработал бы больше никогда.
 *
 * `tickGen === null` — тик, запущенный руками (CLI, тесты). Поколения у него
 * нет, отгораживать нечего.
 */
function isStaleTick(tickGen, currentGen) {
  return tickGen !== null && tickGen !== currentGen;
}

export {
  CLAUDE_WT_DEFAULTS,
  TICK_SILENCE_MS,
  TICK_GRACE_MS,
  FOCUS_SUPPRESS_MS,
  FOLLOW_GRACE_MS,
  isStaleTick,
  mergeClaudeWtConfig,
  TERMINAL_EXECUTABLES,
  isTerminalPath,
  terminalAppName,
  desktopOnlyActions,
  desktopRelearnTarget,
  desktopFollowTarget,
  relearnedDesktop,
  layoutFingerprint,
  focusedSessionIds,
  sameTitleSessionIds,
  unreadFocusedAt,
  suppressFocus,
  applyFocusSuppression,
  applyPendingUnread,
  sessionMark,
  unresolvedTitles,
  indexWanted,
  emptyTickStats,
  recordTick,
  claudeWtHealth,
};
