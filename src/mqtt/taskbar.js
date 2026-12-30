/**
 * Кнопки окон WezTerm на панели задач: зелёная полоса, пока агент работает,
 * жёлтая с миганием, пока ждёт ответа, — как wt рисует сам по OSC 9;4; и
 * ровный оранжевый без полосы на законченном ходе, пока окно не смотрели, —
 * как wt на звонке. «Смотрели» — окно выходило вперёд (focusedAt демона).
 * Ход закончен, а фоновая команда агента идёт (`shell` из дампа ccfzf) —
 * зелёная полоса на 2% поверх того же правила мигания.
 * Отметки человека из ccfzf-picker — `dismiss()` (Mark seen, команда
 * `claude-session-seen`) гасит, `markUnread()` (Mark unread,
 * `claude-session-unread`) зажигает — живут здесь, в памяти службы, потому что
 * подсветку держит этот процесс, а не демон.
 * Почему это делает служба, а не терминал, — в src/claude-wt/taskbar-helpers.js.
 *
 * Мигание жёлтой полосой перед остыванием кеша промпта (`cacheWarn()`, команда
 * `claude-cache-warn`) — слой поверх этого вида, а не второй хозяин полосы:
 * кадр «выкл» и конец мигания возвращают полосу из `applied`. Набор сессий
 * присылает ccfzf-picker целиком, сроки по `cacheAt` считает служба сама.
 * Свой таймер на BLINK_MS заводится, только пока мигает хотя бы одно окно.
 * Фокус окна и «Mark seen» снимают мигание до следующей метки кеша.
 *
 * В режимах звонка `no children` и `off` (флаги в профиле) кнопка дочерней
 * сессии не мигает концом хода (`childHidesButton`, спека
 * docs/superpowers/specs/2026-12-02-taskbar-children-quiet-design.md). Кто
 * ребёнок — общий с доской `createChildIds` (`childIds`), спрашивается только в
 * подавленном режиме. Флаги — два локальных `existsSync` на тик.
 *
 * Про бюджет опроса (AGENTS.md, «claude-wt polling budget»). Таймер раз в
 * TASKBAR_INTERVAL_MS зовёт только getVisibleWindowIds() (~1-3 мс). Путь к exe
 * читается один раз на hwnd (getWindowById), getWindows() не зовётся вовсе,
 * номер рабочего стола тоже. Сеть (индекс сессий и state.json с V:) трогается,
 * только когда на экране есть окна WezTerm, и только файлы их сессий: пока
 * человек сидит в wt, таймер стоит почти ничего.
 *
 * Сброс — на старте и на stop(). Трей гасит службу через kill, и stop() тогда
 * не зовётся: закраска, оставшаяся от прежнего процесса, снимается при
 * следующем старте.
 */
import {
  TBPF, taskbarLook, isWeztermPath, planTaskbar, resetOps, markHolds, pruneMarks,
  isQuietAgent, quietHidesButton, childHidesButton, BLINK_MS,
  cacheWarnDue, blinkBar, cacheWarnKey, parseCacheWarn, newTurnToRemember,
  snoozeWakeDue, snoozeWakeKey, SNOOZE_BLINK_TTL_SEC,
} from '../claude-wt/taskbar-helpers.js';
import fs from 'node:fs';
import { taskbarAgentIds, ownTaskbarSessions } from './taskbar-hide.js';
import path from 'node:path';
import { writeFileAtomic } from '../commands/write-file-atomic.js';
import { bellQuietKeys } from '../claude-wt/bell-children-helpers.js';
import { childrenMutedNow } from '../claude-wt/child-ids.js';
import { NO_BELL_QUIET } from './bell-quiet.js';

// Вопрос агента должен загореться быстро: wt рисует его сразу, а HA-экспорт
// с его 15 с для этого слишком медленный.
const TASKBAR_INTERVAL_MS = 2500;

function startTaskbarState({
  winMan, log, taskbarHideStore, intervalMs = TASKBAR_INTERVAL_MS,
  setIntervalFn = setInterval, clearIntervalFn = clearInterval,
  blinkMs = BLINK_MS, nowSec = () => Math.floor(Date.now() / 1000), bellQuiet = NO_BELL_QUIET,
  childIds = () => new Set(), onBellMailTitles,
  childrenMuted = childrenMutedNow,
  wakesFile = null,
  onWakesChange = () => {},
  autoExtendFile = null,
  onAutoExtendChange = () => {},
}) {
  const off = {
    tick() {}, dismiss() {}, markUnread() {}, cacheWarn() {}, resync() {}, isBlinking: () => false, wokenAt: () => 0,
    wokenUnreadAt: () => 0, snoozedIds: () => new Set(), autoExtendIds: () => new Set(), stop() {},
  };
  // Без кнопок не считается и список тихих: файл от прошлого процесса — убрать,
  // пусть звенят все.
  if (typeof winMan?.hasTaskbarControl !== 'function') {
    bellQuiet.drop();
    return off;
  }
  if (!winMan.hasTaskbarControl()) {
    bellQuiet.drop();
    log('taskbar: в аддоне node-window-manager нет setTaskbarProgress/flashWindow — '
      + 'кнопки окон WezTerm не подсвечиваются (пересоберите vendor/node-window-manager)', 'warn');
    return off;
  }

  // hwnd → окно терминала или null. WezTerm получает кнопки и строки звонка.
  // Остальные терминалы могут только сделать привязку письма неоднозначной.
  // Вердикт один на всю жизнь hwnd: пропавший хэндл забывается.
  const verdicts = new Map();
  let applied = new Map();
  // sessionId → {kind: 'seen'|'unread', at} — отметка человека из пикера.
  let marks = new Map();
  let lastError = '';
  // Режим звонка с прошлого тика — для строки в лог на смене.
  let mutedBefore = false;
  // Мигание перед остыванием кеша и после snooze: наборы от пикера, снятые
  // фокусом или «Mark seen» ключи, окна сессий с последнего тика и те, что
  // мигают сейчас (hwnd → { sessionId, keys }).
  let warnSec = 0;
  let warns = new Map();
  // `wakes` — объединение наборов всех пикеров, `wakesBy` — по отправителям.
  // `wakesBy` лежит ещё и в `wakesFile`: пикер повторяет набор раз в пять минут,
  // и без файла отложенное после рестарта службы всё это время было бы видно.
  const wakesBy = readWakes();
  let wakesSaved = dumpWakes();
  let wakes = mergeWakes();
  // `autoExtend` — объединение наборов всех пикеров, `autoExtendBy` — по
  // отправителям. Лежит в `autoExtendFile`, чтобы красные карточки не мигнули
  // до следующего повтора пикера после рестарта службы.
  const autoExtendBy = readAutoExtend();
  let autoExtendSaved = dumpAutoExtend();
  let autoExtend = mergeAutoExtend();
  let warnDismissed = new Set();
  let bySession = new Map();
  let blinking = new Map();
  let blinkTimer = null;
  let blinkOn = false;

  function readWakes() {
    const out = new Map();
    if (!wakesFile) return out;
    try {
      for (const [from, set] of Object.entries(JSON.parse(fs.readFileSync(wakesFile, 'utf8')))) {
        if (!set || typeof set !== 'object') continue;
        const live = [];
        for (const [id, raw] of Object.entries(set)) {
          const at = typeof raw === 'number' ? raw : (raw && typeof raw === 'object' ? Number(raw.at) : NaN);
          if (!Number.isFinite(at) || at <= 0 || at + SNOOZE_BLINK_TTL_SEC <= nowSec()) continue;
          const unread = typeof raw === 'object' && raw !== null && raw.unread === true;
          live.push([id, { at, ...(unread ? { unread: true } : {}) }]);
        }
        if (live.length) out.set(from, new Map(live));
      }
    } catch (e) {
      if (e.code !== 'ENOENT') log(`taskbar: ${wakesFile} не прочитан — ${e.message}`, 'warn');
    }
    return out;
  }

  function dumpWakes() {
    return JSON.stringify(Object.fromEntries([...wakesBy].map(
      ([from, set]) => [from, Object.fromEntries([...set].map(([id, w]) => [id, w.unread ? { at: w.at, unread: true } : w.at]))],
    )));
  }

  function saveWakes() {
    const next = dumpWakes();
    if (!wakesFile || next === wakesSaved) return;
    try {
      fs.mkdirSync(path.dirname(wakesFile), { recursive: true });
      writeFileAtomic(wakesFile, next);
      wakesSaved = next;
    } catch (e) {
      log(`taskbar: ${wakesFile} не записан — ${e.message}`, 'warn');
    }
  }

  /** Для одного id побеждает больший `at`; при равном `at` сохраняется `unread`. */
  function mergeWakes() {
    const merged = new Map();
    for (const set of wakesBy.values()) {
      for (const [id, w] of set) {
        const prev = merged.get(id);
        if (!prev || w.at > prev.at) {
          merged.set(id, { at: w.at, ...(w.unread === true ? { unread: true } : {}) });
        } else if (w.at === prev.at && w.unread === true && prev.unread !== true) {
          merged.set(id, { at: prev.at, unread: true });
        }
      }
    }
    return merged;
  }

  const wakesSignature = (map) => JSON.stringify([...map].sort(([a], [b]) => a.localeCompare(b)));

  function readAutoExtend() {
    const out = new Map();
    if (!autoExtendFile) return out;
    try {
      const raw = JSON.parse(fs.readFileSync(autoExtendFile, 'utf8'));
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
      for (const [from, list] of Object.entries(raw)) {
        if (!Array.isArray(list)) continue;
        const live = new Set(list.filter(id => typeof id === 'string' && id.trim()));
        if (live.size) out.set(from, live);
      }
    } catch (e) {
      if (e.code !== 'ENOENT') log(`taskbar: ${autoExtendFile} не прочитан — ${e.message}`, 'warn');
    }
    return out;
  }

  function dumpAutoExtend() {
    return JSON.stringify(Object.fromEntries([...autoExtendBy].map(
      ([from, set]) => [from, [...set].sort()],
    )));
  }

  function saveAutoExtend() {
    const next = dumpAutoExtend();
    if (!autoExtendFile || next === autoExtendSaved) return;
    try {
      fs.mkdirSync(path.dirname(autoExtendFile), { recursive: true });
      writeFileAtomic(autoExtendFile, next);
      autoExtendSaved = next;
    } catch (e) {
      log(`taskbar: ${autoExtendFile} не записан — ${e.message}`, 'warn');
    }
  }

  function mergeAutoExtend() {
    const merged = new Set();
    for (const set of autoExtendBy.values()) {
      for (const id of set) merged.add(id);
    }
    return merged;
  }

  const autoExtendSignature = (set) => JSON.stringify([...set].sort());

  function weztermWindows(withMail = false) {
    const ids = winMan.getVisibleWindowIds();
    const present = new Set(ids);
    for (const id of [...verdicts.keys()]) if (!present.has(id)) verdicts.delete(id);
    const windows = [];
    const otherTerminals = [];
    for (const id of ids) {
      if (!verdicts.has(id)) {
        const w = winMan.getWindowById(id);
        const wezterm = Boolean(w && isWeztermPath(w.path));
        const otherTerminal = !wezterm && w && onBellMailTitles && winMan.isTerminalWindow?.(w);
        verdicts.set(id, wezterm || otherTerminal ? { w, wezterm } : null);
      }
      const hit = verdicts.get(id);
      if (!hit) continue;
      if (hit.wezterm) {
        windows.push({ id, title: hit.w.getTitle(), ...(withMail && { pid: hit.w.processId }) });
      } else if (withMail) {
        otherTerminals.push(hit.w);
      }
    }
    // Another terminal's title can block a match but never produces a PID
    // for the WezTerm-only publication. Avoid reading its title when there
    // are no WezTerm windows to match.
    const bellWindows = withMail && windows.length
      ? [...windows, ...otherTerminals.map(w => ({ title: w.getTitle(), pid: 0 }))]
      : windows;
    return { windows, present, bellWindows };
  }

  function apply(ops) {
    // Окно, которое и так впереди, не зажигается: ровная подсветка (в отличие
    // от прежнего FLASHW_TIMERNOFG) встала бы и на нём и держалась бы до
    // следующего перехода на окно. Человек смотрит на него — это и есть
    // просмотр. Активное окно спрашивается только здесь, на редком включении.
    let fg = null;
    for (const op of ops) {
      winMan.setTaskbarProgress(op.id, TBPF[op.state], op.value);
      let flash = op.flash;
      if (flash === 'on') {
        if (fg === null) fg = winMan.getActiveWindowId?.() ?? 0;
        if (fg === op.id) flash = 'skip (foreground)';
        else winMan.flashWindow(op.id, true);
      } else if (flash === 'off') {
        winMan.flashWindow(op.id, false);
      }
      log(`taskbar: ${op.id} ${op.state}${flash ? ` flash ${flash}` : ''}`);
    }
  }

  // Ошибка повторялась бы каждые 2,5 с: в журнал — только новая.
  function report(e) {
    if (e.message === lastError) return;
    lastError = e.message;
    log(`taskbar: ${e.message}`, 'warn');
  }

  function restoreBar(id) {
    const bar = blinkBar(applied.get(id), false);
    winMan.setTaskbarProgress(id, TBPF[bar.state], bar.value);
  }

  function stopBlinkTimer() {
    if (blinkTimer === null) return;
    clearIntervalFn(blinkTimer);
    blinkTimer = null;
  }

  // Кадр мигания. Окно, которое впереди, снимает мигание: человек смотрит на
  // него — это и есть «увидел». Передний hwnd — один вызов на кадр.
  // Обработчик таймера ловит ошибку на месте: необработанное исключение в
  // нём уронило бы всю службу (у src/index.js нет uncaughtException).
  function blinkFrame() {
    try {
      blinkOn = !blinkOn;
      const fg = winMan.getActiveWindowId?.() ?? 0;
      for (const [id, entry] of [...blinking]) {
        if (fg === id) {
          for (const key of entry.keys) warnDismissed.add(key);
          blinking.delete(id);
          restoreBar(id);
          log(`taskbar: ${id} cache warn off (foreground)`);
          continue;
        }
        const bar = blinkBar(applied.get(id), blinkOn);
        winMan.setTaskbarProgress(id, TBPF[bar.state], bar.value);
      }
      if (!blinking.size) stopBlinkTimer();
    } catch (e) {
      report(e);
    }
  }

  // Кто должен мигать сейчас — по наборам пикера (кеш и snooze) и состоянию окон с тика.
  function updateBlink() {
    const due = new Map();
    const now = nowSec();
    const addDue = (hwnd, sessionId, key) => {
      const entry = due.get(hwnd);
      if (!entry) due.set(hwnd, { sessionId, keys: [key] });
      else if (!entry.keys.includes(key)) entry.keys.push(key);
    };
    for (const [sessionId, warn] of warns) {
      const w = bySession.get(sessionId);
      const key = cacheWarnKey(sessionId, warn.cacheAt);
      if (!w || warnDismissed.has(key)) continue;
      // Новый ход запоминается насовсем для этой метки: через минуту хук
      // переведёт сессию в idle, а idle по `updated` от старого хода не
      // отличить — и старый набор зажёг бы мигание на свежем кеше. Одного
      // `active` для этого мало (`newTurnToRemember`): не мигать, пока идёт
      // работа, — дело `cacheWarnDue`.
      if (newTurnToRemember(warn.cacheAt, w.agent)) {
        warnDismissed.add(key);
        continue;
      }
      if (cacheWarnDue(warn, warnSec, now, w.agent)) addDue(w.id, sessionId, key);
    }
    for (const [sessionId, wake] of wakes) {
      const w = bySession.get(sessionId);
      const key = snoozeWakeKey(sessionId, wake.at);
      if (!w || warnDismissed.has(key)) continue;
      if (snoozeWakeDue(wake, now, w.agent)) addDue(w.id, sessionId, key);
    }
    for (const id of blinking.keys()) {
      if (due.has(id)) continue;
      restoreBar(id);
      log(`taskbar: ${id} cache warn off`);
    }
    const started = [...due.keys()].filter(id => !blinking.has(id));
    blinking = due;
    for (const id of started) log(`taskbar: ${id} cache warn on`);
    if (!blinking.size) {
      stopBlinkTimer();
      return;
    }
    if (blinkTimer === null) {
      blinkOn = false;
      blinkTimer = setIntervalFn(blinkFrame, blinkMs);
      blinkTimer?.unref?.();
      blinkFrame();
    }
  }

  function tick() {
    // Список тихих в этом тике уже записан свежим — сбой дальше (аддон) его не
    // портит, удалять незачем.
    let listed = false;
    try {
      const { windows, present, bellWindows } = weztermWindows(Boolean(onBellMailTitles));
      if (!windows.length) onBellMailTitles?.(new Map());
      if (!windows.length && !applied.size) {
        bySession = new Map();
        updateBlink();
        bellQuiet.update([]);
        return;
      }
      const muted = childrenMuted() === true;
      if (muted !== mutedBefore) log(`taskbar: дети ${muted ? 'не мигают' : 'мигают'} (режим звонка)`);
      mutedBefore = muted;
      // Список детей нужен только в подавленном режиме.
      const children = muted ? childIds() : new Set();
      const overrides = taskbarAgentIds(taskbarHideStore, present);
      for (const w of windows) if (overrides.has(w.id)) w.taskbarSessionId = overrides.get(w.id);
      const resolved = windows.length ? winMan.claudeWtWindowAgents(windows, onBellMailTitles, bellWindows) : [];
      const agents = ownTaskbarSessions(resolved, overrides);
      marks = pruneMarks(marks, agents);
      const markOf = a => (markHolds(marks.get(a.sessionId), a.agentUpdated) ? marks.get(a.sessionId).kind : null);
      const quiet = a => quietHidesButton(a) || childHidesButton(a, children, muted);
      const wanted = new Map(agents.map(a => [
        a.id, taskbarLook(a.agentState, Boolean(a.agentSeen), markOf(a), a.shell === true, quiet(a)),
      ]));
      bellQuiet.update(bellQuietKeys({ windows, quiet: new Set(agents.filter(isQuietAgent).map(a => a.id)) }));
      listed = true;
      const { ops, next } = planTaskbar(applied, wanted, present);
      apply(ops);
      applied = next;
      bySession = new Map(agents.map(a => [a.sessionId, {
        id: a.id, agent: { agentState: a.agentState, agentUpdated: a.agentUpdated },
      }]));
      updateBlink();
      lastError = '';
    } catch (e) {
      // Ключ, застрявший в списке тихих, глушил бы звонок вопроса — убрать сразу.
      if (!listed) bellQuiet.drop();
      onBellMailTitles?.(new Map());
      report(e);
    }
  }

  try {
    apply(resetOps(weztermWindows().windows.map(w => w.id)));
  } catch (e) {
    report(e);
  }
  const timer = setIntervalFn(tick, intervalMs);
  timer?.unref?.();

  function mark(sessionId, kind) {
    if (!sessionId) return;
    marks.set(sessionId, { kind, at: Math.floor(Date.now() / 1000) });
    tick();
  }

  /**
   * Mark seen: погасить кнопку сессии сейчас, не дожидаясь тика, в любом
   * состоянии. Отметка сгорает сама, как только хук напишет новое.
   */
  function dismiss(sessionId) {
    // Только идущее мигание: Shift+клик гасит оранжевый конец хода через
    // минуту после него, и отменять этим предупреждение на 50-й минуте
    // или будущий snooze значило бы молча выключить его у большинства сессий.
    for (const entry of blinking.values()) {
      if (entry.sessionId !== sessionId) continue;
      for (const key of entry.keys) warnDismissed.add(key);
    }
    // Защита от гонки с 2,5 с тиком: проснувшийся snooze гасим сразу, даже если
    // окно ещё не попало в `blinking` (будущий snooze не трогаем).
    const wake = wakes.get(sessionId);
    if (wake && nowSec() >= wake.at) warnDismissed.add(snoozeWakeKey(sessionId, wake.at));
    mark(sessionId, 'seen');
  }

  /** Mark unread: зажечь кнопку, даже у просмотренной сессии в review и idle. */
  function markUnread(sessionId) {
    mark(sessionId, 'unread');
  }

  /**
   * Набор от ccfzf-picker: `{from?, warnMin, sessions: [{id, cacheAt}], wakes?: [{id, at}]}`.
   * `sessions` заменяют прежние целиком — сессия, которой в наборе нет, мигать
   * перестаёт. `wakes` заменяют только набор того же `from`: пикеры разных
   * машин шлют свои snooze одной службе; для одного id берётся больший `at`.
   * Снятые ключи, которых в наборах больше нет, забываются: иначе карта росла бы
   * всю жизнь службы. Возвращает число сессий в `sessions`.
   */
  function cacheWarn(body) {
    const parsed = parseCacheWarn(body);
    warnSec = parsed.warnSec;
    warns = parsed.warns;
    const beforeWakes = wakesSignature(wakes);
    if (parsed.wakes.size) wakesBy.set(parsed.from, parsed.wakes);
    else wakesBy.delete(parsed.from);
    wakes = mergeWakes();
    const wakesChanged = wakesSignature(wakes) !== beforeWakes;
    saveWakes();
    const beforeAutoExtend = autoExtendSignature(autoExtend);
    if (parsed.autoExtend.size) autoExtendBy.set(parsed.from, parsed.autoExtend);
    else autoExtendBy.delete(parsed.from);
    autoExtend = mergeAutoExtend();
    const autoExtendChanged = autoExtendSignature(autoExtend) !== beforeAutoExtend;
    saveAutoExtend();
    const keys = new Set([
      ...[...warns].map(([id, w]) => cacheWarnKey(id, w.cacheAt)),
      ...[...wakesBy.values()].flatMap(set => [...set]).map(([id, w]) => snoozeWakeKey(id, w.at)),
    ]);
    warnDismissed = new Set([...warnDismissed].filter(k => keys.has(k)));
    tick();
    if (wakesChanged) onWakesChange();
    if (autoExtendChanged) onAutoExtendChange();
    return warns.size;
  }

  /**
   * Кнопкам этих окон вернули место на панели (addTab, taskbar-hide.js):
   * кнопка новая, полосы и подсветки на ней нет. Забытое окно planTaskbar
   * считает чистым и на ближайшем тике ставит ему вид заново.
   */
  function resync(ids) {
    for (const id of ids) applied.delete(id);
  }

  /** Мигает ли окно сейчас перед остыванием кеша или после snooze — для taskbar-hide.js. */
  function isBlinking(id) {
    return blinking.has(id);
  }

  /** Срок истёкшего snooze сессии в мс (либо 0) — для taskbar-hide.js. */
  function wokenAt(sessionId) {
    const wake = wakes.get(sessionId);
    return wake && nowSec() >= wake.at ? wake.at * 1000 : 0;
  }

  /**
   * Срок истёкшего snooze с возвратом в непрочитанные в epoch-сек (либо 0) —
   * для waiting.js (очередь Answer, счётчик трея и «Ждёт меня»).
   */
  function wokenUnreadAt(sessionId) {
    const wake = wakes.get(sessionId);
    if (!wake || wake.unread !== true) return 0;
    const now = nowSec();
    if (now < wake.at || now >= wake.at + SNOOZE_BLINK_TTL_SEC) return 0;
    if (warnDismissed.has(snoozeWakeKey(sessionId, wake.at))) return 0;
    return wake.at;
  }

  /** Корни snooze с неистёкшим сроком — их деревья прячет дашборд. */
  function snoozedIds() {
    const now = nowSec();
    return new Set([...wakes].filter(([, w]) => w.at > now).map(([id]) => id));
  }

  /** Сессии с активным autoExtend (ручным или родитель-ребёнок) — не краснеют в dashboard и на доске. */
  function autoExtendIds() {
    return new Set(autoExtend);
  }

  return {
    tick,
    dismiss,
    markUnread,
    cacheWarn,
    resync,
    isBlinking,
    wokenAt,
    wokenUnreadAt,
    snoozedIds,
    autoExtendIds,
    stop() {
      clearIntervalFn(timer);
      stopBlinkTimer();
      bellQuiet.drop();
      // Мигающее окно в `applied` может и не лежать (просмотренный review без
      // полосы) — сброс берёт оба списка, иначе жёлтая осталась бы висеть.
      const lit = new Set([...applied.keys(), ...blinking.keys()]);
      blinking = new Map();
      try {
        apply(resetOps([...lit]));
      } catch (e) {
        report(e);
      }
      applied = new Map();
    },
  };
}

export { startTaskbarState, TASKBAR_INTERVAL_MS };
