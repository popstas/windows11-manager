/**
 * Окно скрытого запуска (`background`): дождаться нового терминала, свернуть без
 * фокуса и вернуть фокус тому, у кого его забрали. Отметку и кнопку на панели
 * задач ведёт src/mqtt/taskbar-hide.js.
 */
import { getActiveWindowId, getWindowById, focusWindowById } from '../windows.js';
import { waitForNewWindow } from './restore.js';

// Как у focusSpawnedWindow (project.js): ssh на холодном старте не быстрее.
const WINDOW_WAIT_MS = 15000;

// hwnd, уже разобранные идущими вызовами: два запуска подряд видят одни и те же
// новые окна. Забываются, когда вызовов не осталось, — Windows переиспользует hwnd.
const claimed = new Set();
let waiting = 0;

/**
 * shortcut: «своё» окно — любой новый терминал, которого не было до запуска, и
 * открытый в эти секунды руками свернётся вместо него. Различать по процессу,
 * когда это случится.
 *
 * @returns {Promise<number | null>} hwnd свёрнутого окна
 */
async function minimizeNewWindow(knownIds, {
  prevActive = 0, waitForWindow = waitForNewWindow, getWindow = getWindowById,
  activeId = getActiveWindowId, focusPrev = focusWindowById, log = console.warn, waitMs = WINDOW_WAIT_MS,
} = {}) {
  waiting += 1;
  try {
    // Окно занимается прямо в проверке «уже известно»: между находкой и
    // продолжением после await успел бы опросить второй вызов.
    const win = await waitForWindow({
      has(id) {
        if (knownIds.has(id) || claimed.has(id)) return true;
        claimed.add(id);
        return false;
      },
    }, waitMs);
    if (!win) {
      log('[claude-wt] background: окно не появилось — сворачивать нечего');
      return null;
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
    waiting -= 1;
    if (!waiting) claimed.clear();
  }
}

export { minimizeNewWindow };
