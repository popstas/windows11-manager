/**
 * Чистая логика окна настроек трея: поиск по полям и автосохранение.
 *
 * Без `window` и `document` на верхнем уровне намеренно: модуль гоняет vitest
 * в node (`src/commands/settings-helpers.test.js`), а DOM ему подсовывают
 * поддельный.
 */

/** Запрос — подстрока хотя бы одной части, без учёта регистра; пустой совпадает со всем. */
export function matchesQuery(parts, query) {
  const q = String(query ?? '').trim().toLowerCase();
  if (!q) return true;
  return parts.some((part) => String(part ?? '').toLowerCase().includes(q));
}

/** Строки без пробелов по краям, без пустых: лишний перевод строки правкой не считается. */
export function normalizeLines(text) {
  return String(text ?? '').split('\n').map((l) => l.trim()).filter(Boolean).join('\n');
}

export function sameJson(a, b) {
  return JSON.stringify(a) === JSON.stringify(b);
}

/**
 * Автосохранялка: `schedule()` перезапускает таймер на `delayMs`, по таймеру
 * зовётся `save`. Сохранения идут строго по одному: правка во время идущего
 * `save` даёт ровно один следующий вызов после него, и тот берёт свежие
 * значения (их собирает сам `save`). `flush()` отменяет таймер, пишет
 * отложенное сразу и резолвится, когда записано всё.
 *
 * Отказ `save` уходит в `onError` и автосохранение не выключает: иначе одна
 * отвергнутая node-ом строка молча остановила бы запись до закрытия окна.
 */
export function createAutosaver({
  delayMs,
  save,
  onError = () => {},
  setTimer = (fn, ms) => setTimeout(fn, ms),
  clearTimer = (id) => clearTimeout(id),
}) {
  let timer = null;
  let queued = false;
  let running = null;

  async function drain() {
    try {
      while (queued) {
        queued = false;
        try {
          await save();
        } catch (e) {
          onError(e);
        }
      }
    } finally {
      running = null;
    }
  }

  function kick() {
    queued = true;
    // Через микрозадачу, а не прямым вызовом: drain обнуляет running в своём
    // finally, и синхронно закончившийся проход не должен успеть сделать это
    // раньше, чем running присвоен.
    if (!running) running = Promise.resolve().then(drain);
  }

  function cancelTimer() {
    if (timer === null) return false;
    clearTimer(timer);
    timer = null;
    return true;
  }

  return {
    schedule() {
      cancelTimer();
      timer = setTimer(() => {
        timer = null;
        kick();
      }, delayMs);
    },
    async flush() {
      if (cancelTimer()) kick();
      while (running) await running;
    },
    pending() {
      return timer !== null || queued || running !== null;
    },
  };
}
