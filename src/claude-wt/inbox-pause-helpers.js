/** Pure helpers for the inbox pause. No external I/O. */

/**
 * Начало служебной строки паузы в stdout службы. Трей узнаёт её по началу
 * строки, как `@@w11m-link`; формат меняется только вместе с ним.
 */
const INBOX_MARKER = '@@w11m-inbox ';

const BAD_MINUTES = 'minutes must be a positive number';

/** Время суток для журнала: локальное `HH:MM`. */
function clockLabel(ms) {
  return new Date(ms).toTimeString().slice(0, 5);
}

/** Один показатель минут: положительное конечное число или числовая строка. */
function toMinutes(value) {
  if (typeof value !== 'number' && typeof value !== 'string') return null;
  if (typeof value === 'string' && value.trim() === '') return null;
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : null;
}

/**
 * Тело просьбы о паузе → минуты. Приходит и числом, и строкой (MQTT-стиль), и
 * объектом из http. Нет значения — пауза до resume (`minutes: null`).
 */
function parsePauseMinutes(payload) {
  let body = payload;
  if (typeof body === 'string' && body.trim().startsWith('{')) {
    try {
      body = JSON.parse(body);
    } catch {
      return { error: BAD_MINUTES };
    }
  }
  if (body === undefined || body === null || (typeof body === 'string' && body.trim() === '')) {
    return { minutes: null };
  }
  if (typeof body === 'object' && !Array.isArray(body)) {
    if (body.minutes === undefined || body.minutes === null) return { minutes: null };
    body = body.minutes;
  }
  const minutes = toMinutes(body);
  return minutes === null ? { error: BAD_MINUTES } : { minutes };
}

/**
 * Аргумент CLI `inbox pause [minutes]` → тело http-просьбы. Не число уходит
 * строкой как есть: NaN в JSON стал бы `null`, а `null` служба читает как
 * «пауза до resume», и опечатка молча включила бы бессрочную паузу.
 */
function pauseRequestBody(arg) {
  if (arg === undefined) return {};
  const n = Number(arg);
  return { minutes: Number.isFinite(n) ? n : String(arg) };
}

/**
 * Состояние паузы → служебная строка для трея. `label` — человеку: когда
 * пауза кончится; считается здесь, чтобы трей не знал о часовом поясе.
 */
function pauseLine(state, label = clockLabel) {
  const body = { paused: Boolean(state?.paused) };
  if (body.paused && Number.isFinite(state.until)) {
    body.until = state.until;
    body.label = label(state.until);
  }
  return INBOX_MARKER + JSON.stringify(body);
}

export { INBOX_MARKER, clockLabel, parsePauseMinutes, pauseLine, pauseRequestBody };
