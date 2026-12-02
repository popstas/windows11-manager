/** Pure helpers for the inbox pause. No external I/O. */

/** Время суток для журнала: локальное `HH:MM`. */
function clockLabel(ms) {
  return new Date(ms).toTimeString().slice(0, 5);
}

export { clockLabel };
