/**
 * Окно новой сессии по просьбе head-session (`POST /claude-wt/session-new`).
 *
 * Дорога та же, что у `terminal-new` из пикера (`openClaudeProject` с
 * `reuseOpen: false`): терминал из реестра, профиль по `cwd` из
 * `claudeWt.projects`, окно ищется по имени сессии. Отличий три:
 * - удалённая команда — шаблон `claudeWt.launchSession`, на той стороне
 *   обёртка `~/bin/claude-wt-new`, она и зовёт `claude -n <имя> --session-id …`;
 * - id сессии известен заранее (пришёл в просьбе или сгенерирован здесь) и
 *   уходит в ответ — по нему голова находит новую сессию в реестре pc-virt;
 * - отказ возвращается кодом (`status`), а не только строкой в журнал: у
 *   этой просьбы есть кому ответить.
 *
 * Ответ уходит сразу после spawn; окно ловится хвостом, как у
 * `openClaudeProject`.
 *
 * Ребёнок скрытого head (отметка `background`) получает её до spawn и
 * сворачивается по hwnd; в зону не ставится — та ждёт заголовка, и окно висело
 * бы на экране. В реестр детей (`child-registry.js`) он пишется здесь же.
 */
import { spawn } from 'node:child_process';
import { vendorOf } from './vendors.js';
import { randomUUID } from 'node:crypto';
import { getClaudeWtConfig, isTerminalWindow } from './index.js';
import { getWindows, getActiveWindowId, getWindowById, focusWindowById, placeWindowBelow } from '../windows.js';
import { planWtLaunch, profileForTerminal, parseCursorPoint } from './project-helpers.js';
import { chooseTerminal } from './terminal-helpers.js';
import { focusSpawnedWindow, focusNewTerminalWindow, placeSpawnedWindow } from './project.js';
import { placeChildWindow } from './child-place.js';
import { recordChild as recordChildEntry } from './child-registry.js';
import { spawnTerminal, minimizeNewWindow } from './background-window.js';
import { claudeWtSessions } from './view.js';
import { parseSessionNewRequest } from './session-new-helpers.js';
import { startTiming } from './timing.js';

const terminalWindows = () => getWindows().filter(isTerminalWindow);

/**
 * Сессии с окном на этой машине — тот же источник, из которого демон строит
 * `windows[]` файла трекера. Зовётся только вторым проходом session-new (каталог
 * вне claudeWt.projects): живой head там — условие права на spawn.
 */
function openSessionIds() {
  const res = claudeWtSessions({ brief: true });
  if (!res?.ok) return new Set();
  return new Set(res.sessions.filter(s => s.open && s.windowId).map(s => s.id));
}

function safeActiveId(activeId) {
  try {
    return activeId() || 0;
  } catch {
    return 0;
  }
}

/**
 * Вернуть фокус окну, где человек работал до spawn, если его забрал ребёнок.
 *
 * Сами мы ребёнку фокус не отдаём, но его может отдать ОС или терминал при
 * создании окна. Проверка одна, сразу после постановки: активным стал именно
 * ребёнок, а прежнее окно ещё живо. Возврат — `focusWindowById` (подъём по
 * hwnd, годится и нетерминальному окну), не `focusTerminalWindow`: тот при
 * промахе зовёт GoToDesktopNumber и мог бы увести человека на другой стол.
 *
 * @returns {boolean} фокус возвращён
 */
function restoreFocus({ child, prev, name, activeId, getWindow, focusPrev }) {
  try {
    if (!prev || prev === child) return false;
    if (activeId() !== child) return false;
    if (!getWindow(prev)) return false;
    if (!focusPrev(prev)) return false;
    console.log(`[claude-wt] session-new ${name}: фокус возвращён ${prev}`);
    return true;
  } catch (e) {
    console.error(`[claude-wt] session-new ${name}: фокус не возвращён — ${e.message}`);
    return false;
  }
}

/**
 * Положить окно coord по глубине сразу под head (Стас 07.12: head сверху, как
 * в раскладке группы). Зовётся после `restoreFocus`, и только неактивное окно:
 * если фокус вернуть было некуда (прежнее окно закрыто, возврат не удался),
 * coord остаётся поверх — окно над head лучше, чем ввод в невидимое окно.
 * `placeBelow` — `SetWindowPos` без активации; фокус и подъём не трогает.
 *
 * @returns {boolean} встало под head
 */
function putUnderHead({ child, head, name, activeId, placeBelow }) {
  try {
    if (activeId() === child) {
      console.warn(`[claude-wt] session-new ${name}: coord активен — под head ${head} не кладу`);
      return false;
    }
    const r = placeBelow(child, head);
    if (!r?.ok) {
      console.warn(`[claude-wt] session-new ${name}: под head ${head} не встало — ${r?.reason ?? '?'}`);
      return false;
    }
    console.log(`[claude-wt] session-new ${name}: под head ${head}`);
    return true;
  } catch (e) {
    console.error(`[claude-wt] session-new ${name}: под head не встало — ${e.message}`);
    return false;
  }
}

/**
 * @returns {Promise<{ ok: true, action: 'spawn', sessionId: string, name: string }
 *   | { ok: false, status: number, reason: string, action?: string }>}
 */
async function openNewSession(body, deps = {}) {
  const {
    cfg = getClaudeWtConfig(),
    spawnProcess = spawn,
    listWindows = terminalWindows,
    focusByTitle = focusSpawnedWindow,
    focusNew = focusNewTerminalWindow,
    newId = randomUUID,
    placeChild = placeChildWindow,
    placeOld = placeSpawnedWindow,
    liveHeadIds = openSessionIds,
    activeId = getActiveWindowId,
    getWindow = getWindowById,
    focusPrev = focusWindowById,
    placeBelow = placeWindowBelow,
    isBackground = () => false,
    markBackground,
    minimizeNew = minimizeNewWindow,
    recordChild = recordChildEntry,
  } = deps;
  const parsed = parseSessionNewRequest(body, {
    projects: cfg.projects,
    newId,
    headZones: cfg.headZones,
    childCwdRoot: cfg.childCwdRoot,
    isLiveHead: id => liveHeadIds().has(id),
  });
  if (!parsed.ok) return parsed;
  const { vars } = parsed;

  if (!Array.isArray(cfg.launchSession?.args) || !cfg.launchSession.args.length) {
    return { ok: false, status: 500, reason: 'claudeWt.launchSession.args is empty' };
  }
  // Второй проход держится на двух проверках: строковой здесь и `pwd -P` в
  // обёртке. Шаблон без {childCwdRoot} молча выключил бы вторую — симлинк под
  // корнем, ведущий наружу, прошёл бы. Отказ вместо тишины.
  if (vars.childCwdRoot && !cfg.launchSession.args.some(a => String(a).includes('{childCwdRoot}'))) {
    return {
      ok: false,
      status: 500,
      reason: 'claudeWt.launchSession has no {childCwdRoot}: the wrapper would not re-check claudeWt.childCwdRoot',
    };
  }
  const raw = body && typeof body === 'object' ? body : {};
  const cursor = parseCursorPoint(raw.cursor, { noAutoplace: raw.noAutoplace === true });
  const mark = deps.mark ?? startTiming(`session-new ${vars.name}`);
  const { chosen, message } = chooseTerminal(raw.terminal, cfg, 'launchSession');
  if (message) console.error(message);
  const { command, args } = planWtLaunch({
    launch: cfg.launchSession,
    vars,
    // Профиль — по проекту из списка: своему, иначе проекту head (spawn по
    // проекту head), иначе глобальный.
    profile: profileForTerminal(parsed.profileCwd, chosen.name, cfg),
    terminal: chosen.entry,
    // sessionId у этой дороги есть всегда (присланный или придуманный), и
    // обрыв ssh возвращает окно в ту же сессию шаблоном `launch`.
    retry: cfg.launch,
  });
  if (!command) {
    return { ok: false, status: 500, reason: 'claudeWt: no terminal named by the request or the config' };
  }
  mark('plan');
  // Список окон снимается до запуска и только курсорной дороге: после spawn
  // новое окно уже не отличить, а без курсора окно ищется по заголовку.
  const headId = vars.headId === '-' ? null : vars.headId;
  const childPlan = Boolean(headId || parsed.zone);
  const background = Boolean(headId && markBackground && isBackground(headId));
  const known = background || (cursor && !childPlan) ? new Set(listWindows().map(w => w.id)) : null;
  // Окно, где человек работает сейчас, — до spawn: ребёнку head фокус не
  // положен никогда (решение Стаса 04.12), и если его всё же отдадут ОС или
  // терминал при создании окна, фокус вернётся сюда.
  const prevActive = childPlan ? safeActiveId(activeId) : 0;
  let hidden = null;
  let pid;
  try {
    if (background) {
      const agent = vendorOf(raw.agent);
      hidden = markBackground(vars.sessionId, vars.name, agent.openNew ? { pendingAgent: agent.id } : undefined);
    }
    pid = spawnTerminal(spawnProcess, command, args, background && cfg);
  } catch (e) {
    hidden?.drop();
    return { ok: false, status: 500, action: 'spawn', reason: e.message };
  }
  mark('spawn');
  // Хвостом и с `.catch()` — по той же причине, что у `openClaudeProject`:
  // ответ ждут сейчас, а необработанное отклонение роняет служебный процесс.
  // Ребёнок head (или явная зона) ставится по основным зонам, и хвост тогда
  // всегда по имени: у него есть хук `place`. Курсор остаётся откатом — нет
  // плана (зоны не разрешились, окна head нет), окно встаёт как раньше.
  //
  // Фокуса ребёнку нет ни в одной из веток (решение Стаса 04.12): хвост идёт с
  // `raise: false` (ни фокуса, ни перехода на стол), откат ставит окно без
  // подъёма. После постановки — страховка `restoreFocus`, затем coord под head
  // по глубине (`under` в ответе постановки) — уже после возврата фокуса.
  const place = (w, title, m, c) => Promise.resolve()
    .then(() => placeChild(w, { sessionId: vars.sessionId, headId, zone: parsed.zone, name: vars.name, mark: m }))
    .catch((e) => {
      console.error(`[claude-wt] session-new ${vars.name}: зона не применилась — ${e.message}`);
      return null;
    })
    .then(r => r ?? placeOld(w, title, m, c, { raise: false }))
    .then((r) => {
      restoreFocus({ child: w.id, prev: prevActive, name: vars.name, activeId, getWindow, focusPrev });
      if (r?.under) putUnderHead({ child: w.id, head: r.under, name: vars.name, activeId, placeBelow });
      return r;
    });
  // Ребёнка скрытого head `placeChild` не видит, а без записи в реестре он до
  // 20 с обычная сессия: первый ответ попадает в Answer. Запись — до `attach`:
  // тот сразу проходит по кнопкам и спрашивает детей.
  const adopt = (hwnd) => {
    if (!hwnd) return;
    try {
      recordChild({ sessionId: vars.sessionId, headId, windowId: hwnd, desktop: null, name: vars.name });
    } catch (e) {
      console.error(`[claude-wt] session-new ${vars.name}: в реестр детей не записан — ${e.message}`);
    }
    hidden?.attach(hwnd);
  };
  let tail;
  if (background) tail = minimizeNew(known, { prevActive, pid }).then(adopt);
  else if (childPlan) tail = focusByTitle(vars.name, { mark, cursor, place, raise: false });
  else if (cursor) tail = focusNew(known, { ...deps, mark, cursor, defaultZone: true });
  else tail = focusByTitle(vars.name, { mark });
  Promise.resolve(tail).catch((e) => {
    console.error(`[claude-wt] failed to focus ${vars.name}: ${e.message}`);
  });
  return { ok: true, action: 'spawn', sessionId: vars.sessionId, name: vars.name };
}

export { openNewSession, restoreFocus };
