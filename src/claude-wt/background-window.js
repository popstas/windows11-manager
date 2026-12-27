/**
 * Окно скрытого запуска (`background`): запустить терминал, дождаться его окна,
 * свернуть без фокуса и вернуть фокус тому, у кого его забрали. Отметку и кнопку
 * на панели задач ведёт src/mqtt/taskbar-hide.js.
 */
import { getActiveWindowId, getWindowById, getAllWindowIds, focusWindowById } from '../windows.js';
import { isWeztermPath } from './taskbar-helpers.js';
import { waitForNewWindow } from './restore.js';

// Как у focusSpawnedWindow (project.js): ssh на холодном старте не быстрее.
const WINDOW_WAIT_MS = 15000;
const WINDOW_POLL_MS = 250;
// Свёрнутое сразу после появления окно не успевает набрать размер и остаётся
// 616x404 (замер на minipc 27.12).
const SETTLE_MS = 300;
// Первый ShowWindow самого WezTerm на холодном старте мог ещё не случиться: придя
// после нашего minimize, он спрятал бы окно.
const RECHECK_MS = [1000, 5000];
// Служебные окна того же процесса.
const SERVICE_TITLES = new Set(['', 'wezterm wgl extension probing window', 'Default IME', 'MSCTFIME UI']);

// hwnd, уже разобранные идущими вызовами: два запуска подряд видят одни и те же
// новые окна. Забываются, когда вызовов не осталось, — Windows переиспользует hwnd.
const claimed = new Set();
let waiting = 0;

/**
 * Запустить терминал отсоединённым. `cfg` передаёт только скрытый запуск:
 * WezTerm тогда стартует невидимым (Windows подменяет его первый ShowWindow на
 * SW_HIDE), если не выключено `claudeWt.backgroundHiddenStart`.
 *
 * @returns {number | undefined} pid, по которому искать невидимое окно
 */
function spawnTerminal(spawnProcess, command, args, cfg) {
  const hide = Boolean(cfg) && cfg.backgroundHiddenStart !== false && isWeztermPath(command);
  const child = spawnProcess(command, args, { detached: true, stdio: 'ignore', ...(hide && { windowsHide: true }) });
  child.unref();
  return hide ? child.pid : undefined;
}

/** Окно процесса среди всех, включая невидимые: `getWindows()` такие отбрасывает. */
async function waitForProcessWindow(pid, timeoutMs, {
  windowIds = getAllWindowIds, getWindow = getWindowById, pollMs = WINDOW_POLL_MS,
} = {}) {
  // Чужой hwnd стоит одного OpenProcess за всё ожидание, а не каждый такт.
  const others = new Set();
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    for (const id of windowIds()) {
      if (others.has(id)) continue;
      const w = getWindow(id);
      if (w?.processId !== pid) others.add(id);
      else if (!SERVICE_TITLES.has(w.getTitle())) return w;
    }
    if (Date.now() >= deadline) return null;
    await new Promise(resolve => setTimeout(resolve, pollMs));
  }
}

/** Невидимая сессия без кнопки недопустима: свернуть ещё раз, не вышло — показать. */
function reveal(w) {
  if (w.isVisible()) return;
  w.minimize();
  if (!w.isVisible()) w.restore();
}

/**
 * С `pid` (скрытый старт WezTerm) своё окно — окно этого процесса.
 *
 * shortcut: без `pid` (Windows Terminal, `backgroundHiddenStart: false`, по pid
 * не нашлось) «своё» окно — любой новый терминал, которого не было до запуска, и
 * открытый в эти секунды руками свернётся вместо него. Окно процесса, впервые
 * появившееся позже обоих ожиданий (30 с), так и останется невидимым.
 *
 * @returns {Promise<number | null>} hwnd свёрнутого окна
 */
async function minimizeNewWindow(knownIds, {
  pid, prevActive = 0, waitForWindow = waitForNewWindow, waitForPid = waitForProcessWindow,
  settleMs = SETTLE_MS, recheckMs = RECHECK_MS, getWindow = getWindowById,
  activeId = getActiveWindowId, focusPrev = focusWindowById, log = console.warn, waitMs = WINDOW_WAIT_MS,
} = {}) {
  waiting += 1;
  let own = null;
  try {
    if (pid) own = await waitForPid(pid, waitMs);
    // Окно занимается прямо в проверке «уже известно»: между находкой и
    // продолжением после await успел бы опросить второй вызов.
    let win = own ?? await waitForWindow({
      has(id) {
        if (knownIds.has(id) || claimed.has(id)) return true;
        claimed.add(id);
        return false;
      },
    }, waitMs);
    // Окно процесса могло появиться, пока шёл прежний поиск: само оно не покажется.
    if (pid && !own) {
      own = await waitForPid(pid, 0);
      win = own ?? win;
    }
    if (!win) {
      log('[claude-wt] background: окно не появилось — сворачивать нечего');
      return null;
    }
    if (own) {
      claimed.add(own.id);
      await new Promise(resolve => setTimeout(resolve, settleMs));
    }
    const active = activeId();
    const back = active === win.id ? prevActive : active;
    win.minimize();
    const prev = back && activeId() !== back ? getWindow(back) : null;
    // Спрятанному окну фокус не отдаётся: запуск из окна ввода пикера прячет его
    // раньше, чем появляется терминал, и ввод ушёл бы в невидимое.
    if (prev && prev.isVisible?.() !== false) focusPrev(back);
    return win.id;
  } finally {
    // И при исключении: окно процесса не должно остаться невидимым.
    if (own) {
      reveal(own);
      for (const ms of recheckMs) setTimeout(reveal, ms, own).unref();
    }
    waiting -= 1;
    if (!waiting) claimed.clear();
  }
}

export { spawnTerminal, waitForProcessWindow, minimizeNewWindow };
