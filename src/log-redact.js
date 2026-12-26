/**
 * Тело просьбы для журнала — без промпта и текста озвучки целиком.
 *
 * `terminal-prompt` везёт первый промпт новой сессии (до 8 КБ), а журнал
 * службы пишет входящее целиком — и по http, и по MQTT. Промпт — приватный
 * текст человека, и 8 КБ на каждую просьбу в файле журнала ни к чему
 * (решение head 2026-11-21). Вместо него — длина и начало: этого хватает,
 * чтобы узнать просьбу при разборе, и не хватает, чтобы журнал стал копией
 * переписки.
 */

const HEAD = 80;

function shortPrompt(prompt, label = 'prompt') {
  const bytes = Buffer.byteLength(prompt, 'utf8');
  const head = [...prompt].slice(0, HEAD).join('');
  const cut = head.length < prompt.length ? '…' : '';
  return `<${label} ${bytes} bytes: ${head}${cut}>`;
}

/**
 * Объект тела с укороченными `prompt`, `text`, `nameText` и `audio.data` (озвучка
 * `claude-say`: текст до 2000 символов, аудио в base64 до мегабайтов);
 * прочее — как было.
 */
function redactBody(body) {
  if (!body || typeof body !== 'object') return body;
  const hasPrompt = typeof body.prompt === 'string';
  const hasText = typeof body.text === 'string';
  const hasAudio = typeof body.audio?.data === 'string';
  const hasNameText = typeof body.nameText === 'string';
  if (!hasPrompt && !hasText && !hasAudio && !hasNameText) return body;
  const out = { ...body };
  if (hasPrompt) out.prompt = shortPrompt(body.prompt);
  if (hasText) out.text = shortPrompt(body.text, 'text');
  if (hasNameText) out.nameText = shortPrompt(body.nameText, 'nameText');
  if (hasAudio) out.audio = { ...body.audio, data: `<${body.audio.data.length} base64 chars>` };
  return out;
}

/** Сырой payload MQTT строкой для журнала: JSON с `prompt`, `text`, `nameText` или `audio` укорачивается, прочее — как пришло. */
function redactPayload(payload) {
  const raw = Buffer.isBuffer(payload) ? payload.toString() : String(payload ?? '');
  if (!['"prompt"', '"text"', '"audio"', '"nameText"'].some((key) => raw.includes(key))) return raw;
  try {
    const parsed = JSON.parse(raw);
    const redacted = redactBody(parsed);
    return redacted === parsed ? raw : JSON.stringify(redacted);
  } catch {
    // Битый JSON с аудио целиком не пишется: мегабайты base64 в журнале.
    return raw.length > 1000 ? `${raw.slice(0, 200)}… <${raw.length} chars>` : raw;
  }
}

export { redactBody, redactPayload };
