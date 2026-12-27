/**
 * Долгий опрос кнопок ответов доски: `GET /claude-wt/answers?wait=<мс>`.
 *
 * Плагин присылает версию своего кадра (`If-None-Match`), и запрос ждёт здесь,
 * пока кадр не станет другим или не выйдет срок. Без этого верхний ряд
 * менялся только на опросе плагина раз в 2 с, то есть через 0,1–1,7 с после
 * переключения окна (разбор 04.12, нота «Быстрое переключение верхнего ряда
 * доски»).
 *
 * Смену сторож замечает сам. Раз в `ACTIVE_CHECK_MS` он спрашивает
 * `getActiveWindowId()` — это `GetForegroundWindow()` и ничего больше. Кадр
 * (`answers.frame()`: процесс окна, состояние сессии из памяти) собирается сразу
 * на смене окна и раз в `REBUILD_MS` на смены внутри окна: новый вопрос, конец
 * хода, вкладка WezTerm. Событиям самой службы (нажатие, меню, откат, экран
 * диалога) не нужно ждать таймера: они зовут `poke()`.
 *
 * Ждущих нет — таймеров нет: в простое без доски служба не делает ничего.
 * `getWindows()` здесь не зовётся (бюджет опроса, AGENTS.md).
 */

const ACTIVE_CHECK_MS = 100;
const REBUILD_MS = 1000;
// Таймер Node изредка срабатывает на миллисекунду раньше по `Date.now()`: без
// запаса сборка уезжает на следующий тик, у слотов это 4 с вместо 2.
const EARLY_TIMER_MS = 50;
// Плагин ждёт 8 с (меньше своей отметки «устарело», 9 с); предел с запасом.
const MAX_WAIT_MS = 10000;
// Признак поддержки на каждом ответе `GET /claude-wt/answers`. Значение —
// предел `wait`. Плагин без признака опрашивает по-старому, раз в 2 с.
const WAIT_HEADER = 'X-Answers-Wait';

/**
 * Тот же сторож держит и долгий опрос слотов (`GET /claude-wt/slots?wait=`):
 * без `activeWindowId` окно считается неизменным, и кадр собирается раз в
 * `rebuildMs`. Кадр слотов читает сеть и `getWindows()`, поэтому у слотов
 * `checkMs = rebuildMs = SLOTS_REBUILD_MS` (2 с, прежний опрос плагина), а не
 * 100 мс и 1 с, как здесь.
 *
 * @param {{ frame: () => { version: string }, activeWindowId?: () => unknown,
 *   checkMs?: number, rebuildMs?: number,
 *   now?: () => number, setTimer?: typeof setTimeout, clearTimer?: typeof clearTimeout }} deps
 */
function createAnswersWait({
  frame, activeWindowId = () => null, checkMs = ACTIVE_CHECK_MS, rebuildMs = REBUILD_MS,
  now = Date.now, setTimer = setTimeout, clearTimer = clearTimeout,
}) {
  // { version, resolve, reject, timer }
  const waiters = new Set();
  let ticker = null;
  let lastHwnd = null;
  let lastBuild = -Infinity;

  const readHwnd = () => {
    try {
      return activeWindowId();
    } catch {
      // Не прочитали окно — считаем, что оно сменилось: лишняя сборка дешевле
      // пропущенной смены.
      return Symbol('unknown');
    }
  };

  function remove(waiter) {
    if (!waiters.delete(waiter)) return false;
    clearTimer(waiter.timer);
    if (waiters.size === 0 && ticker !== null) {
      clearTimer(ticker);
      ticker = null;
    }
    return true;
  }

  /** Собрать кадр и отдать его тем, чья версия устарела. */
  function build() {
    let shown;
    try {
      shown = frame();
    } catch (e) {
      for (const waiter of [...waiters]) if (remove(waiter)) waiter.reject(e);
      return;
    }
    lastBuild = now();
    for (const waiter of [...waiters]) {
      if (waiter.version !== shown.version && remove(waiter)) waiter.resolve(shown);
    }
  }

  function tick() {
    ticker = null;
    const hwnd = readHwnd();
    if (hwnd !== lastHwnd || now() - lastBuild >= rebuildMs - EARLY_TIMER_MS) {
      lastHwnd = hwnd;
      build();
    }
    if (waiters.size > 0 && ticker === null) ticker = setTimer(tick, checkMs);
  }

  /**
   * Ждать кадра другой версии не дольше `ms` (обрезается до `MAX_WAIT_MS`).
   * Промис: кадр, `null` — срок вышел, отказ — `frame()` бросил. `cancel` —
   * клиент ушёл: ждущий снимается молча, промис остаётся висеть.
   */
  function wait(version, ms) {
    const waiter = { version };
    const promise = new Promise((resolve, reject) => {
      waiter.resolve = resolve;
      waiter.reject = reject;
    });
    waiter.timer = setTimer(() => {
      if (remove(waiter)) waiter.resolve(null);
    }, Math.min(Math.max(0, ms), MAX_WAIT_MS));
    if (waiters.size === 0) {
      // Кадр только что собрал обработчик запроса: отсчёт от него.
      lastHwnd = readHwnd();
      lastBuild = now();
    }
    waiters.add(waiter);
    if (ticker === null) ticker = setTimer(tick, checkMs);
    return { promise, cancel: () => { remove(waiter); } };
  }

  /** Кадр мог смениться по событию службы: собрать сразу, не ждать таймера. */
  function poke() {
    if (waiters.size > 0) build();
  }

  /** Остановка службы: всем ждущим 304, таймеров не остаётся. */
  function stop() {
    for (const waiter of [...waiters]) if (remove(waiter)) waiter.resolve(null);
  }

  return { wait, poke, stop, size: () => waiters.size };
}

export { createAnswersWait, ACTIVE_CHECK_MS, REBUILD_MS, MAX_WAIT_MS, WAIT_HEADER };
