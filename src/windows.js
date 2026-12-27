import { windowManager, addon, Window } from 'node-window-manager';
import { getConfig } from './config.js';
import { getAppFromPath, isWindowMatchRule } from './window-match.js';
import { matchRules, isWindowExcluded, isMinimized } from './windows-helpers.js';

const EXCLUDED_TITLES = [
  'Default IME',
  'Program Manager',
  'GlowWindow_',
  'Переключение задач',
];

const EXCLUDED_PATHS = [
  'TextInputHost.exe',
  'LogiOverlay.exe',
];

// Raw hwnds of visible top-level windows. Unlike getWindows(), makes no
// OpenProcess/getTitle call per window, so it is cheap enough to poll.
function getVisibleWindowIds() {
  if (!addon || !addon.getWindows) return [];
  return addon.getWindows().filter(id => addon.isWindowVisible(id));
}

// Все верхнеуровневые hwnd, и невидимые тоже: так ищется окно скрытого запуска.
function getAllWindowIds() {
  return addon?.getWindows ? addon.getWindows() : [];
}

// Bare hwnd of the foreground window — GetForegroundWindow() and nothing else.
// windowManager.getActiveWindow() wraps the same hwnd in a Window, whose
// constructor calls initWindow (OpenProcess + exe path); that is exactly the
// per-tick cost the claude-wt daemon is written to avoid.
function getActiveWindowId() {
  if (!addon || !addon.getActiveWindow) return 0;
  return addon.getActiveWindow();
}

// Когда человек в последний раз трогал ввод этой машины, секунды Unix, или null
// (аддон собран до getUserIdleMs, GetLastInputInfo отказал, исключение). Один
// системный вызов без перебора окон - в цикле можно.
function getLastInputAt(nowMs = Date.now()) {
  try {
    const idleMs = addon?.getUserIdleMs?.();
    if (!Number.isFinite(idleMs) || idleMs < 0) return null;
    return Math.floor((nowMs - idleMs) / 1000);
  } catch {
    return null;
  }
}

// A single known hwnd, at the cost of one initWindow (OpenProcess + exe path)
// instead of the whole getWindows() sweep. For pollers that already know which
// handles they care about; returns null for a handle that is no longer a window.
function getWindowById(id) {
  if (!addon) return null;
  const w = new Window(id);
  return w.isWindow() ? w : null;
}

/**
 * Кнопка окна на панели задач: прогресс и мигание, по hwnd любого процесса.
 *
 * Функции живут в вендорном аддоне (vendor/node-window-manager, lib/windows.cc).
 * Аддон, собранный до них, их не знает — тогда вызовы молча ничего не делают,
 * а `hasTaskbarControl()` говорит зовущему, что рисовать нечем.
 *
 * `state` — TBPFLAG: 0 нет, 1 бегущая полоса, 2 обычная, 4 ошибка, 8 пауза.
 */
function hasTaskbarControl() {
  return Boolean(addon?.setTaskbarProgress && addon?.flashWindow);
}

function setTaskbarProgress(id, state, value = 0) {
  if (!hasTaskbarControl()) return false;
  return addon.setTaskbarProgress(id, state, value);
}

// on: мигать, пока окно не выйдет на передний план; off: перестать.
function flashWindow(id, on) {
  if (!hasTaskbarControl()) return false;
  return addon.flashWindow(id, Boolean(on));
}

/**
 * Сама кнопка окна на панели задач (ITaskbarList::DeleteTab/AddTab), по hwnd
 * любого процесса: убрать и вернуть. Окно при этом живёт и остаётся в
 * Alt+Tab. Аддон, собранный до этих функций, их не знает — вызовы молча
 * дают false, а `hasTabControl()` говорит зовущему, что прятать нечем.
 */
function hasTabControl() {
  return Boolean(addon?.deleteTab && addon?.addTab);
}

function deleteTab(id) {
  if (!hasTabControl()) return false;
  return addon.deleteTab(id);
}

function addTab(id) {
  if (!hasTabControl()) return false;
  return addon.addTab(id);
}

/**
 * Иконка окна (WM_SETICON) по hwnd любого процесса: .ico или картинка
 * (.png и т.п.). Пустой путь снимает поставленную снаружи иконку. Иконку
 * держит этот процесс: пока он жив, окно её показывает.
 */
function hasWindowIconControl() {
  return Boolean(addon?.setWindowIcon);
}

function setWindowIcon(id, path) {
  if (!hasWindowIconControl()) return false;
  return addon.setWindowIcon(id, String(path ?? ''));
}

/**
 * Значок в правом нижнем углу кнопки окна на панели задач
 * (ITaskbarList3::SetOverlayIcon), по hwnd любого процесса. Пустой путь —
 * снять. Виден только на кнопке панели задач и только при включённых в
 * Windows значках на кнопках. Explorer теряет его при перезапуске — новый
 * `getTaskbarWindow()` говорит, что значки пора поставить заново.
 */
function hasOverlayIconControl() {
  return Boolean(addon?.setOverlayIcon && addon?.getTaskbarWindow);
}

function setOverlayIcon(id, path, description = '') {
  if (!hasOverlayIconControl()) return false;
  return addon.setOverlayIcon(id, String(path ?? ''), String(description ?? ''));
}

// hwnd панели задач (Shell_TrayWnd), 0 — нет; смена — explorer перезапущен.
function getTaskbarWindow() {
  if (!hasOverlayIconControl()) return 0;
  return addon.getTaskbarWindow();
}

/**
 * Положить окно по глубине сразу под другое (`SetWindowPos` с
 * hWndInsertAfter), без активации, переноса и смены размера, по hwnd любого
 * процесса. Права на передний план для этого не нужны — в отличие от
 * `bringToTop()`, который отдаёт окну фокус. Так coord встаёт под своего head
 * (`placeChildWindow` → `session-new`).
 *
 * Ответ `{ ok: true }` или `{ ok: false, reason }`: аддон собран до этой
 * функции, окно исчезло, head поверх всех (`WS_EX_TOPMOST` — вставка под него
 * сделала бы поверх всех и окно; обычное окно и так ниже).
 */
function placeWindowBelow(id, aboveId) {
  if (!addon?.placeWindowBelow) return { ok: false, reason: 'аддон собран без placeWindowBelow' };
  const r = addon.placeWindowBelow(id, aboveId);
  if (r === 1) return { ok: true };
  if (r === -1) return { ok: false, reason: `окно ${aboveId} поверх всех (topmost)` };
  return { ok: false, reason: `SetWindowPos не прошёл (${id} под ${aboveId})` };
}

/**
 * Bring a window to the foreground, un-minimizing it first if needed.
 *
 * Признак свёрнутого — общая isMinimized(), а не свой порог. Прежде здесь
 * стояло -30000 «потому что Windows паркует на -32000», и это оказалось
 * неправдой: замер на popstas-pc 19.08.2026 показал -20480, то есть условие не
 * срабатывало никогда. restore() не звался, оставался голый bringToTop(), и
 * свёрнутое окно выходило на передний план свёрнутым — нажатие на сессию в
 * пикере и на панели выглядело как «ничего не происходит». Порог -10000 из
 * isMinimized() ловит обе парковки и не задевает монитор слева от главного.
 *
 * Проверка нужна по-прежнему: restore() разворачивает и развёрнутое на весь
 * экран окно, а звать его на каждый фокус значило бы отменять максимизацию.
 *
 * Consumers used to call a `focusWindow` that this package never defined.
 */
function focusWindowById(id) {
  const w = getWindowById(id);
  if (!w) return false;
  if (isMinimized(w.getBounds())) w.restore();
  w.bringToTop();
  return true;
}

function getWindows() {
  const windows = windowManager.getWindows();
  const list = [];
  for (const window of windows) {
    if (!window.isVisible()) continue;
    const title = window.getTitle();
    if (!title) continue;
    if (isWindowExcluded({
      title,
      path: window.path,
      excludedTitles: EXCLUDED_TITLES,
      excludedPaths: EXCLUDED_PATHS,
    })) continue;
    window.title = title;
    list.push(window);
  }
  return list;
}

function getMatchedRules(w) {
  const config = getConfig();
  return matchRules(w, config.windows);
}

function getWindowInfo(w) {
  const config = getConfig();
  let msg = getAppFromPath(w.path);
  msg += ` (${w.getTitle()})`;
  if (config.debug) {
    msg += `\npath: ${w.path}` +
      `\nbounds: ${JSON.stringify(w.getBounds())}` +
      `\nproc: ${w.processId}\n`;
  }
  return msg;
}

function findWindows(rule) {
  if (rule.title) {
    rule.titleMatch = rule.title;
    delete rule.title;
  }
  if (rule.path) {
    rule.pathMatch = rule.path;
    delete rule.path;
  }
  const windows = getWindows();
  if (!windows) return;
  return windows.filter(w => isWindowMatchRule(w, rule));
}

function findWindow({ title }) {
  return findWindows({ title })[0];
}

// находит окно по параметрам
// TODO: поддержка pathMatch, exclude
function getWindow(rule) {
  if (rule.titleMatch) {
    return findWindow({ title: rule.titleMatch });
  }
  if (rule.window === 'current') {
    return windowManager.getActiveWindow();
  }
  if (parseInt(rule.window)) {
    return getWindows().find((w) => w.id === Number(rule.window));
  }
}

/**
 * Resolve a rule to a window and focus it.
 *
 * Consumers used to call a `focusWindow` that this package never defined.
 */
function focusWindow(rule) {
  const windows = findWindows(rule);
  if (!windows || !windows.length) {
    console.log(`focusWindow: no window matched rule ${JSON.stringify(rule)}`);
    return false;
  }
  return focusWindowById(windows[0].id);
}

export { matchRules, isWindowExcluded } from './windows-helpers.js';
export {
  getVisibleWindowIds,
  getAllWindowIds,
  getLastInputAt,
  hasTaskbarControl,
  setTaskbarProgress,
  flashWindow,
  placeWindowBelow,
  hasTabControl,
  deleteTab,
  addTab,
  hasWindowIconControl,
  setWindowIcon,
  hasOverlayIconControl,
  setOverlayIcon,
  getTaskbarWindow,
  getActiveWindowId,
  getWindowById,
  focusWindowById,
  focusWindow,
  getWindows,
  getAppFromPath,
  isWindowMatchRule,
  getMatchedRules,
  getWindowInfo,
  findWindows,
  findWindow,
  getWindow,
};
