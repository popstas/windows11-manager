/**
 * Озвучка вопросов (`claude-say`, `POST /claude-wt/say {text, id?, audio?}`):
 * чистая часть — разбор тела, разбивка текста по письму и цепочки голосов.
 *
 * Два пути (решение Стаса 05.12). Основной: готовое аудио `audio: {format,
 * data}` (Silero на pc-virt, mp3 или wav в base64) — играется как есть, `text`
 * тогда только для журнала. Запасной, без `audio`: встроенный TTS Windows
 * (SAPI) на этой машине, смесь русского и английского — каждый отрезок своим
 * голосом. Очередь и проигрывание — `say-queue.js`.
 */

/** Наибольший текст в символах: вопрос агента с вариантами ответа влезает с запасом. */
const MAX_SAY_CHARS = 2000;

/** Наибольшее аудио после декодирования: минуты речи даже в wav 16 бит 24 кГц. */
const MAX_AUDIO_BYTES = 5 * 1024 * 1024;

const AUDIO_FORMATS = ['mp3', 'wav'];

/**
 * Предел тела запроса: base64 раздувает аудио на 4/3, плюс текст и поля JSON.
 * Больше — 413 от http-сервера ещё до разбора.
 */
const MAX_SAY_BODY_BYTES = Math.ceil(MAX_AUDIO_BYTES / 3) * 4 + 64 * 1024;

/**
 * Умолчания голосов SAPI (женская пара, есть на nb). Имя ищется подстрокой
 * среди установленных голосов, по порядку; не нашлось ни одного — любой голос
 * языка, затем голос системы.
 */
const DEFAULT_VOICES = {
  ru: ['Irina'],
  en: ['Zira'],
};

const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;

/** Подпись формата по первым байтам: mp3 — тег ID3 или синхрослово кадра, wav — RIFF…WAVE. */
function sniffAudio(buf) {
  if (buf.length >= 12 && buf.toString('latin1', 0, 4) === 'RIFF' && buf.toString('latin1', 8, 12) === 'WAVE') return 'wav';
  if (buf.length >= 3 && buf.toString('latin1', 0, 3) === 'ID3') return 'mp3';
  if (buf.length >= 2 && buf[0] === 0xff && (buf[1] & 0xe0) === 0xe0) return 'mp3';
  return null;
}

/** `audio` тела → `{ok: true, format, data: Buffer}` или `{ok: false, error}`. */
function parseAudio(audio, { maxBytes = MAX_AUDIO_BYTES } = {}) {
  if (!audio || typeof audio !== 'object' || Array.isArray(audio)) return { ok: false, error: 'bad audio' };
  const { format, data } = audio;
  if (!AUDIO_FORMATS.includes(format)) return { ok: false, error: `audio format must be ${AUDIO_FORMATS.join(' or ')}` };
  if (typeof data !== 'string' || !data) return { ok: false, error: 'no audio data' };
  const clean = data.replace(/\s+/g, '');
  const tooLarge = `audio too large (max ${maxBytes} bytes)`;
  // Длина base64 известна до декодирования: огромное отсекается без выделения памяти.
  if (Math.floor(clean.length / 4) * 3 > maxBytes + 2) return { ok: false, error: tooLarge };
  if (clean.length % 4 !== 0 || !BASE64.test(clean)) return { ok: false, error: 'audio data is not base64' };
  const buf = Buffer.from(clean, 'base64');
  if (!buf.length) return { ok: false, error: 'no audio data' };
  if (buf.length > maxBytes) return { ok: false, error: tooLarge };
  if (sniffAudio(buf) !== format) return { ok: false, error: `audio data is not ${format}` };
  return { ok: true, format, data: buf };
}

const CYRILLIC = /\p{Script=Cyrillic}/u;
const LATIN = /\p{Script=Latin}/u;

/** Язык символа: `ru`, `en` или `null` — цифры, пробелы, знаки и прочие письмена. */
function charLang(ch) {
  if (CYRILLIC.test(ch)) return 'ru';
  if (LATIN.test(ch)) return 'en';
  return null;
}

/**
 * Текст → отрезки `[{lang, text}]` по письму: кириллица — `ru`, латиница —
 * `en`. Цифры, пробелы и знаки прилипают к предыдущему отрезку, а в начале
 * текста — к первому. Текст не меняется: склейка отрезков даёт его же. Без
 * букв вовсе — один отрезок языка `fallback`.
 */
function splitByScript(text, { fallback = 'ru' } = {}) {
  const segments = [];
  let lead = '';
  for (const ch of String(text ?? '')) {
    const lang = charLang(ch);
    const last = segments[segments.length - 1];
    if (!lang) {
      if (last) last.text += ch;
      else lead += ch;
    } else if (last && last.lang === lang) {
      last.text += ch;
    } else {
      segments.push({ lang, text: (segments.length ? '' : lead) + ch });
    }
  }
  if (!segments.length && lead) segments.push({ lang: fallback, text: lead });
  return segments;
}

/** Цепочка голосов из конфига: массив или строка через запятую; пусто — умолчание. */
function voiceChain(raw, fallback) {
  const list = Array.isArray(raw) ? raw : (typeof raw === 'string' ? raw.split(',') : []);
  const names = list.map((v) => String(v ?? '').trim()).filter(Boolean);
  return names.length ? names : [...fallback];
}

/** `claudeWt.say` → `{enabled, voices: {ru: [...], en: [...]}}`. Включено по умолчанию. */
function normalizeSayConfig(raw) {
  const cfg = raw && typeof raw === 'object' ? raw : {};
  return {
    enabled: cfg.enabled !== false,
    voices: {
      ru: voiceChain(cfg.ruVoices, DEFAULT_VOICES.ru),
      en: voiceChain(cfg.enVoices, DEFAULT_VOICES.en),
    },
  };
}

/**
 * Тело → `{ok: true, text, id, audio}` или `{ok: false, error}`. Строку (MQTT)
 * разбирает как JSON. Текст не трогается, кроме проверки на пустоту.
 *
 * С `audio` текст необязателен и не ограничен — он только для журнала;
 * `audio` в ответе — `{format, data: Buffer}` или `null`.
 *
 * Кривое аудио при непустом `text` — не отказ (решение head 05.12: вопрос
 * должен прозвучать): `{ok: true, audio: null, fallback: 'sapi', why}`, текст
 * прочитает SAPI. Без текста — отказ с причиной аудио.
 */
function parseSayPayload(payload, { maxChars = MAX_SAY_CHARS, maxBytes = MAX_AUDIO_BYTES } = {}) {
  let body = payload;
  if (Buffer.isBuffer(body)) body = body.toString();
  if (typeof body === 'string') {
    try {
      body = JSON.parse(body || '{}');
    } catch {
      return { ok: false, error: 'bad json' };
    }
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) return { ok: false, error: 'bad body' };
  const id = typeof body.id === 'string' || typeof body.id === 'number' ? String(body.id).slice(0, 80) : '';
  const text = typeof body.text === 'string' ? body.text : '';
  if (body.audio !== undefined && body.audio !== null) {
    const audio = parseAudio(body.audio, { maxBytes });
    if (audio.ok) return { ok: true, text, id, audio: { format: audio.format, data: audio.data } };
    if (!text.trim()) return audio;
    if ([...text].length > maxChars) return { ok: false, error: `${audio.error}; text too long for fallback (max ${maxChars} chars)` };
    return { ok: true, text, id, audio: null, fallback: 'sapi', why: audio.error };
  }
  if (!text.trim()) return { ok: false, error: 'empty text' };
  if ([...text].length > maxChars) return { ok: false, error: `text too long (max ${maxChars} chars)` };
  return { ok: true, text, id, audio: null };
}

/** Годится ли текст для запасного чтения SAPI: непустой и в пределе. */
function textFitsTts(text, maxChars = MAX_SAY_CHARS) {
  return typeof text === 'string' && Boolean(text.trim()) && [...text].length <= maxChars;
}

/** Начало текста для журнала одной строкой. */
function shortText(text, max = 80) {
  const chars = [...String(text ?? '').replace(/\s+/g, ' ').trim()];
  return chars.length > max ? `${chars.slice(0, max).join('')}…` : chars.join('');
}

export {
  MAX_SAY_CHARS, MAX_AUDIO_BYTES, MAX_SAY_BODY_BYTES, AUDIO_FORMATS, DEFAULT_VOICES,
  charLang, splitByScript, voiceChain, normalizeSayConfig, sniffAudio, parseAudio, parseSayPayload, textFitsTts, shortText,
};
