import { getWindows } from '../windows.js';
import { getMons } from '../monitors.js';
import { isMinimized } from '../windows-helpers.js';
import { readState } from './state.js';
import { backgroundIds, backgroundWindows } from './taskbar-hide-store.js';
import {
  loadShellSessionsFor, loadSessionIndexAndOwnersFor, loadSessionSourcesFor, loadCodexChildIdsFor, loadOrphanChildIdsFor, loadDumpSessionFor, loadSessionRowsFor,
} from './sessions.js';
import { resolveSession, markedOwners } from './tracker-helpers.js';
import { stripTitleDecoration } from './title-helpers.js';
import { getClaudeWtConfig, isTerminalWindow } from './index.js';
import { buildSessionList, agentIds } from './view-helpers.js';
import { loadProgress, createProgressReader } from './progress.js';
import { quietFlags, seenSinceUpdate, withVendorAgents, withDumpContext, validVendorTurn } from './progress-helpers.js';
import { isTurnSource } from './vendors.js';
import { loadMeta } from './meta.js';
import { listSnapshots } from './snapshotter.js';
import { noTiming } from './timing.js';
import { listDir } from './net-reads.js';
import { dockCommandsFor } from './project-helpers.js';
import { loadDockSkills, learnedFor } from './dock-skills.js';
import { resolveBellMailTitles } from './bell-mail-helpers.js';

/**
 * Session id -> hwnd for every claude terminal on screen right now.
 *
 * openSessionIds() answers the same question but throws the handle away, and
 * the picker cannot focus a window it has no handle for.
 *
 * `minimized` (Set) — куда сложить id сессий, чьё окно сейчас свёрнуто.
 * Читается здесь, по живому окну: bounds слота трекер у свёрнутого окна не
 * переписывает (`step` в tracker-helpers.js), и по ним свёрнутость не видна
 * никогда. Правило — `isMinimized` из windows-helpers.js, своего порога нет.
 * `getBounds()` — только у победивших окон, по одному на открытую сессию.
 *
 * Окно с отметкой скрытой сессии (`markedOwners`) идёт по hwnd, а не по
 * заголовку. `opened` (Map) — куда сложить id → `{title, cwd}` открытых.
 */
function openSessionMap(sessionIndex, state, minimized = null, opened = null) {
  const list = getWindows().filter(isTerminalWindow)
    .map(w => ({ w, id: w.id, titles: [stripTitleDecoration(w.getTitle())] }));
  const marks = backgroundWindows();
  const owners = marks.length ? markedOwners(list, marks, loadSessionRowsFor(getClaudeWtConfig())) : new Map();
  const claimed = new Set([...owners.values()].map(o => o.id));
  const wins = new Map();
  for (const { w, titles: [title] } of list) {
    const owner = owners.get(w.id);
    const resolved = owner ?? resolveSession(title, sessionIndex, state.slots);
    if (!resolved?.id || (!owner && claimed.has(resolved.id))) continue;
    // Same title on two windows: keep the larger hwnd (newest). Ties in the
    // dump no longer block — resolveSession already picked a best id.
    const prev = wins.get(resolved.id);
    if (prev && w.id <= prev.id) continue;
    wins.set(resolved.id, w);
    opened?.set(resolved.id, { title, cwd: resolved.cwd });
  }
  if (minimized) {
    for (const [id, w] of wins) {
      let bounds = null;
      try { bounds = w.getBounds(); } catch { bounds = null; }
      if (isMinimized(bounds)) minimized.add(id);
    }
  }
  return new Map([...wins].map(([id, w]) => [id, w.id]));
}

/**
 * id → `cacheAt`, после которого уже был новый ход (`ownCache`). Живёт с
 * процессом: дамп отстаёт, а служба собирает список чаще, чем он обновляется.
 */
const cacheSpent = new Map();

/**
 * Открытые сессии без слота — в форме слота. Окно, свёрнутое с рождения
 * (скрытый запуск), слота не имеет, пока его не развернут, а без строки в списке
 * такой сессии нет ни на доске, ни в HA, и `claude-focus` её не знает.
 * `marks` — их отметки `focusedAt`/`unreadAt` из состояния.
 */
function slotlessOpen(opened, slots, marks) {
  const out = {};
  for (const [id, hit] of opened) {
    if (!slots[id]) out[id] = { titles: [hit.title], cwd: hit.cwd ?? '', ...marks?.[id] };
  }
  return out;
}

/**
 * Everything the picker needs about claude sessions, open and closed.
 *
 * State comes from disk rather than the daemon's in-memory copy: the daemon
 * writes on every change of the layout fingerprint, so the file is current, and
 * reading it keeps this usable from a process that is not running the watcher.
 *
 * `mark` — секундомер звеньев (`./timing.js`), и по умолчанию его нет: почти
 * всё здесь читается с сетевого диска, а зовут эту функцию и пикер, и экспорт
 * в Home Assistant. Разбивка нужна только в горячем пути открытия сессии, где
 * человек ждёт; в остальных вызовах она забила бы журнал.
 *
 * `brief` — список без состояния агента: пропускаются `loadProgress` и
 * `loadMeta`, и вместе с ними единственные два звена, которые здесь чего-то
 * стоят. Замер на popstas-pc: состояние, окна и фоновые агенты — 19 мс на всё,
 * прогресс — 669 мс, мета — 760 мс; каталог лежит на сетевом диске, и читается
 * из него файл на сессию. Зовущему, который решает «есть ли открытое окно
 * этого каталога», ни то, ни другое не нужно: `meta` в таком решении не
 * участвует вовсе, а `progress` — только тай-брейком при равном `focusedAt`,
 * где `lastActivityAt()` и так падает на `slot.lastSeen`. Пикеру список нужен
 * целиком — ему полтора лишних поля и есть весь смысл списка.
 *
 * `oneOff` — вызов по команде, а не по таймеру: полный список не должен
 * завести в службе опрос сотен закрытых сессий (`loadProgress`).
 */
function claudeWtSessions({ mark = noTiming, brief = false, openOnly = false, oneOff = false } = {}) {
  const cfg = getClaudeWtConfig();
  if (!cfg.enabled) return { ok: false, reason: 'claudeWt.enabled is false in config' };
  if (!cfg.statePath) return { ok: false, reason: 'claudeWt.statePath is not set in config' };
  const state = readState(cfg.statePath, { cached: true });
  mark('sessions:state');
  // Фоновый агент пишет состояние под своим id, а слота у него нет: без
  // `agents` его файл никто бы не прочитал, и работающая сессия выглядела бы
  // замершей на том, что сказала перед уходом в фон.
  //
  // Всё из дампов — одним проходом: каждый проход — сетевой stat.
  const { index, agents, shells, deploys, heads, leaves, owners, vendors, contexts, cacheAts, live } = loadSessionSourcesFor(cfg);
  const minimized = new Set();
  const opened = new Map();
  const openMap = openSessionMap(index, state, minimized, opened);
  mark('sessions:openMap');
  // Скрытая сессия свёрнутой читателям не называется (`backgroundIds`).
  if (minimized.size) for (const id of backgroundIds()) minimized.delete(id);
  // `brief` отметок не берёт: по `focusedAt` хоткей проекта выбирает сессию, и
  // «просмотрено» у скрытой увело бы его от видимого окна.
  const slots = { ...state.slots, ...slotlessOpen(opened, state.slots, brief ? {} : state.marks) };
  // Прогресс и мета читаются только здесь — то есть пока открыт пикер. Каталог
  // лежит на сетевом диске, и в тике демона им не место.
  const slotIds = Object.keys(slots);
  // `openOnly` — состояние и мета только у открытых: закрытые строки в списке
  // остаются, но без полей агента. Окна уже сопоставлены (`openMap`), и это
  // ничего не стоит, а слотов на машине копятся сотни — на ноутбуке 458 давали
  // ~900 обращений по SMB за вызов и около десяти секунд занятой службы.
  const openIds = openOnly ? new Set(openMap.keys()) : null;
  const ids = agentIds({ slotIds, agents, openIds });
  mark('sessions:agents');
  // У codex файла хука нет: его состояние приезжает в дампе (`vendors`) и
  // встаёт только туда, где записи хука нет. Контекст Claude — тоже из дампа
  // (`withDumpContext`).
  const progress = brief ? {} : withDumpContext(
    withVendorAgents(loadProgress(cfg.progressDir, ids, Date.now(), { oneOff }), ids, vendors), ids, contexts,
  );
  mark('sessions:progress');
  const metaIds = openIds ? slotIds.filter(id => openIds.has(id)) : slotIds;
  const meta = brief ? {} : loadMeta(cfg.progressDir, metaIds, Date.now(), { oneOff });
  mark('sessions:meta');
  const list = buildSessionList({
    slots, openMap, mons: getMons(), progress, meta, agents, shells, deploys, heads, leaves, owners,
    vendors, minimized, cacheAts, cacheSpent,
  });
  mark('sessions:build');
  // `heads` — полное дерево head-сессий из того же прохода: в `list` только
  // сессии со слотом на этой машине, и обход потомков (ряд группы на доске)
  // оборвался бы на промежуточном coord без слота.
  // Только явное `live: false`: про сессию без поля дампа «не знаем».
  const closed = new Set(Object.keys(live ?? {}).filter((id) => live[id] === false));
  return { ok: true, sessions: list, heads, closed };
}

/**
 * Сессия за каждым из перечисленных окон: [{id, title}] → [{id, sessionId, cwd}].
 *
 * Для служб, которые оформляют окна claude снаружи: кнопку на панели задач
 * (src/mqtt/taskbar.js) и иконку окна (src/mqtt/window-icons.js). Окна они
 * находят сами и дёшево; здесь только сопоставление заголовка с сессией. В
 * отличие от claudeWtSessions(), без getWindows() (~30 мс), прогресса и меты:
 * зовут это раз в несколько секунд. Индекс кэшируется у своего загрузчика.
 *
 * Окно без сессии в ответ не попадает.
 */
function claudeWtWindowSessions(windows, onVendors) {
  const { out, vendors } = windowSessions(windows);
  onVendors?.(vendors);
  return out;
}

/**
 * `claudeWtWindowSessions` и заодно вендоры (codex) того же прохода по дампам:
 * `claudeWtWindowAgents` берёт из них состояние codex, не платя за второй
 * сетевой stat.
 */
function windowSessions(windows, onBellMailTitles, bellWindows = windows) {
  const cfg = getClaudeWtConfig();
  if (!cfg.enabled || !cfg.statePath || !windows?.length) {
    onBellMailTitles?.(new Map());
    return { out: [], vendors: {} };
  }
  const state = readState(cfg.statePath, { cached: true });
  // Владелец сессии (projectCwd дампа) — по id, поэтому и у окна, найденного
  // по своей истории заголовков, а не по дампу: иконка и значки worktree —
  // основного проекта. Один проход по дампам на оба: каждый — сетевой stat.
  const { index, owners, vendors, tasks, contexts, bellMailCandidates } =
    loadSessionIndexAndOwnersFor(cfg, undefined, undefined, Boolean(onBellMailTitles));
  onBellMailTitles?.(resolveBellMailTitles(bellWindows, bellMailCandidates));
  const out = [];
  for (const w of windows) {
    // Заголовок без префиксов zellij/WezTerm: по нему ищется сессия и по нему
    // же — значок проекта (badges, src/claude-wt/window-icons-helpers.js).
    const title = stripTitleDecoration(w.title);
    const hit = w.taskbarSessionId ? { id: w.taskbarSessionId } : resolveSession(title, index, state.slots);
    if (!hit) continue;
    const slot = state.slots[hit.id] ?? state.marks?.[hit.id];
    out.push({
      id: w.id, sessionId: hit.id, cwd: hit.cwd || slot?.cwd || '', projectCwd: owners[hit.id] ?? '',
      focusedAt: slot?.focusedAt ?? 0, unreadAt: slot?.unreadAt ?? 0, title,
      // Задача вольта (`task` дампа ccfzf) — по ней доска прячет `/sess2task`.
      task: Boolean(tasks?.[hit.id]),
      // Вендор агента — только у чужого (codex): по нему служба иконок ставит
      // значок `windowIcons.vendorBadges`. У окна Claude ключа нет.
      ...(vendors?.[hit.id]?.vendor ? { vendor: vendors[hit.id].vendor } : {}),
    });
  }
  return { out, vendors: vendors ?? {}, contexts: contexts ?? {} };
}

/**
 * То же плюс состояние агента: [{id, title}] → [{id, sessionId, cwd, agentState, agentSeen, agentUpdated,
 * agentApiError, agentQuestionOpen, agentQuiet, agentUnread, agentLoudUnseen, shell}].
 * С сети читаются state.json только переданных окон (кэш 3 с у loadProgress).
 * `agentSeen` — окно выходило вперёд после последней записи агента
 * (`seenSinceUpdate`, тот же признак, что у пикера и панели). `shell` — ход
 * закончен, а фоновая команда идёт (`loadShellSessions`, из дампа ccfzf).
 * `agentQuiet` — хук назвал конец хода тихим (`quiet` в state.json, только у
 * review/idle). `agentUnread` — в слоте стоит «непросмотрено» от
 * `claude-session-unread` новее фокуса окна: та отметка переживает запись хука
 * и поэтому сильнее quiet (отметка службы `markHolds` сгорает на stop).
 * `agentLoudUnseen` — окно не выходило вперёд после конца последнего нетихого
 * хода (`loudAt` хука новее `focusedAt` слота): его итог Стас не видел, и
 * тихий ход кнопку не гасит. Без `loudAt` (старый хук) — false.
 */
function claudeWtWindowAgents(windows, onBellMailTitles, bellWindows) {
  const { out: resolved, vendors } = windowSessions(windows, onBellMailTitles, bellWindows);
  if (!resolved.length) return [];
  const cfg = getClaudeWtConfig();
  const ids = resolved.map(r => r.sessionId);
  // Состояние codex — из дампа, где файла хука нет (`withVendorAgents`).
  const progress = withVendorAgents(loadProgress(cfg.progressDir, ids), ids, vendors);
  const shells = loadShellSessionsFor(cfg);
  return resolved.map(r => ({
    ...r,
    agentState: progress[r.sessionId]?.state ?? null,
    agentSeen: seenSinceUpdate({ focusedAt: r.focusedAt }, progress[r.sessionId]),
    agentUpdated: progress[r.sessionId]?.updated ?? 0,
    agentApiError: progress[r.sessionId]?.apiError === true,
    agentQuestionOpen: Boolean(progress[r.sessionId]?.question),
    ...quietFlags(r, progress[r.sessionId]),
    shell: shells.has(r.sessionId),
  }));
}

// Клавиш верхнего ряда доски (`KEYS` в dock/answers.js).
const DOCK_KEYS = 5;

// Блоки поставил ход `/sdd-compact` (`codeBlocksCommand` хука): вместо
// `копир.` доска показывает `compact →`.
const SDD_COMPACT_RE = /^\/sdd-compact(\s|$)/;

let choicesReader = null;

/**
 * Вопросы последнего ответа и состояние верхнего ряда доски в одном окне:
 * {id, title} → {sessionId, title, state, choices, question, freeQuestion,
 * apiError, fresh, contextPct, task, cwd, projectCwd, commands} или `null` (нет
 * сессии или записи хука).
 *
 * Для кнопок ответов доски (src/claude-wt/dock/answers.js). Сессия ищется как
 * у остальных служб, а state.json читается своим кешем на один файл:
 * `loadProgress` с одним id вытеснил бы из общего кеша сессии панели задач.
 * `fresh` в опциях — прочитать файл мимо всех кешей (перед печатью); `fresh`
 * в ответе — поле хука «сессия чистая». `title` — уже без приставок
 * zellij/WezTerm.
 *
 * `commands` — ряд команд для фазы сессии (`fresh` без `choices` и не в
 * `active` → `start`, иначе `done`; при вопросах и во время хода это экран
 * скиллов доски):
 * закреплённые команды проекта, выученные скиллы (`dock-skills.json`), общие
 * `dockCommands`; порог контекста и задача уже учтены (`dockCommandsFor`).
 * `question` — открыт ли вопрос AskUserQuestion (хук держит его текст, пока
 * вызов не закрыт); сам текст доске не нужен, его берёт пикер — `questionText`
 * (`''`, если вопроса нет).
 *
 * `codeBlock` — последний блок кода финального ответа (`codeBlocks` хука),
 * если он не обрезан, иначе `null`: `копир.` и `compact →` доски. Текст живёт
 * только в памяти службы, в кадр и ответы http не уходит. `afterSddCompact` —
 * блоки поставил ход `/sdd-compact` (`codeBlocksCommand`).
 */
function claudeWtWindowChoices(win, { fresh = false } = {}) {
  if (!win) return null;
  const { out: [found], vendors, contexts } = windowSessions([win]);
  if (!found) return null;
  choicesReader ??= createProgressReader();
  const cfg = getClaudeWtConfig();
  const hook = choicesReader.read(cfg.progressDir, found.sessionId, { fresh });
  // Fresh file failure must still refuse typing, even with rollout telemetry.
  if (!hook) return null;
  if (!validVendorTurn({ ...hook, vendor: found.vendor })) return null;
  const ids = [found.sessionId];
  const progress = withDumpContext(withVendorAgents({ [found.sessionId]: hook }, ids, vendors), ids, contexts)[found.sessionId];
  const { cwd, projectCwd, task } = found;
  const owner = projectCwd || cwd;
  const isFresh = progress.fresh === true;
  // Вопросы — значит, ход уже был: экрану скиллов при ответах нужен ряд
  // «сделано». Идёт ход (`active`) — тоже: экран скиллов во время хода
  // показывает ряд «сделано» и на первом ходе чистой сессии.
  const phase = isFresh && !progress.choices && progress.state !== 'active' ? 'start' : 'done';
  const contextPct = progress.contextPct ?? 0;
  const lastBlock = (progress.codeBlocks ?? []).at(-1);
  const codeBlock = lastBlock && !lastBlock.truncated ? { lang: lastBlock.lang, text: lastBlock.text } : null;
  return {
    sessionId: found.sessionId, title: found.title, state: progress.state, choices: progress.choices,
    ...(found.vendor ? { vendor: found.vendor } : {}),
    ...(isTurnSource(progress.source)
      ? { source: progress.source, turnId: progress.turnId } : {}),
    question: Boolean(progress.question),
    questionText: typeof progress.question === 'string' ? progress.question : '',
    freeQuestion: progress.freeQuestion === true, apiError: progress.apiError === true, fresh: isFresh,
    contextPct, task: Boolean(task),
    cwd, projectCwd,
    codeBlock, afterSddCompact: SDD_COMPACT_RE.test(progress.codeBlocksCommand ?? ''),
    // Кадр `review` пикера (ADR 0004): identity `review:<turnAt>`, сводка — текст без answer.json.
    turnAt: Number(progress.turnAt) || 0, summary: typeof progress.summary === 'string' ? progress.summary : '',
    // Команды доски — по проекту-владельцу, как иконки окон (projectFor).
    // Клавиш под команды пять, при свободном вопросе — три (две заняты
    // `да` и `делай сам`): выученные получают только оставшиеся места.
    commands: dockCommandsFor(owner, cfg, {
      phase, learned: learnedFor(loadDockSkills(cfg.progressDir), owner, phase), contextPct, hasTask: Boolean(task),
      slots: progress.freeQuestion === true ? DOCK_KEYS - 2 : DOCK_KEYS,
    }),
  };
}

/**
 * Id сессий, у которых есть метка head (<sessionId>.json в каталоге меток).
 *
 * Метку никто не удаляет, она «действует, пока сессия жива». Здесь этого
 * достаточно: спрашивают только про сессии с открытым окном, а открытое окно и
 * есть живая сессия. Поэтому читается только список файлов, без содержимого.
 */
function claudeWtHeadIds(dir) {
  if (!dir) return new Set();
  try {
    return new Set(listDir(dir)
      .filter(name => name.endsWith('.json') && !name.startsWith('.'))
      .map(name => name.slice(0, -'.json'.length)));
  } catch {
    return new Set();
  }
}

/**
 * Id codex-детей head (строки дампа `vendor: "codex"` с `headId`). Каталог
 * `children` их не называет: файл ребёнка назван spawn-id, а окно codex
 * привязано к `agentId`. Без дампа или при выключенном claude-wt — пусто.
 */
function claudeWtCodexChildIds() {
  const cfg = getClaudeWtConfig();
  if (!cfg.enabled) return new Set();
  return loadCodexChildIdsFor(cfg);
}

/** Id детей, чей родитель не жив (`loadOrphanChildIdsFor`). Выключен claude-wt — пусто. */
function claudeWtOrphanChildIds() {
  const cfg = getClaudeWtConfig();
  if (!cfg.enabled) return new Set();
  return loadOrphanChildIdsFor(cfg);
}

/** Строка дампов по id (`loadDumpSessionFor`) для ответа закрытой сессии; выключен claude-wt — `null`. */
function claudeWtDumpSession(id, opts) {
  const cfg = getClaudeWtConfig();
  return cfg.enabled ? loadDumpSessionFor(cfg, id, opts) : null;
}

/**
 * Remembered layouts for the picker / MQTT menu.
 *
 * Reads the snapshots file directly so this works even when the daemon is not
 * the process answering the call (windows-mqtt loads the library separately).
 */
function claudeWtSnapshots() {
  const cfg = getClaudeWtConfig();
  if (!cfg.enabled) return { ok: false, reason: 'claudeWt.enabled is false in config' };
  try {
    return { ok: true, snapshots: listSnapshots(cfg) };
  } catch (e) {
    return { ok: false, reason: e.message };
  }
}

export {
  openSessionMap, claudeWtSessions, claudeWtWindowSessions, claudeWtWindowAgents, claudeWtWindowChoices,
  claudeWtHeadIds, claudeWtCodexChildIds, claudeWtOrphanChildIds, claudeWtSnapshots, claudeWtDumpSession,
};
