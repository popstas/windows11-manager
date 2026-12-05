/**
 * Озвучка вопросов: `claude-say {text, id?, audio?: {format, data}}` (http
 * `/claude-wt/say`). Есть `audio` (mp3/wav в base64, Silero на pc-virt) —
 * играется оно, `text` только для журнала. Нет — запасной путь: SAPI на этой
 * машине, текст по отрезкам кириллица/латиница.
 *
 * Отвечает сразу, не дожидаясь чтения: `{ok: true, queued: true, position}`.
 * Отказ — `{ok: false, error}` с кодом 200, как у прочих отказов claude-wt
 * (`answer()` CLI claude-wt читает `ok: false` при любом коде).
 *
 * Откат на SAPI (решение head 05.12: вопрос должен прозвучать): кривое аудио
 * или незаписанный временный файл при непустом `text` — текст читает SAPI, в
 * ответе `fallback: 'sapi', why`; упавший плеер — то же в очереди, после
 * ответа (там только журнал).
 *
 * Конфиг (`claudeWt.say`) читается на каждую просьбу: выключатель в окне
 * настроек действует без перезапуска службы.
 */
import {
  normalizeSayConfig, parseSayPayload, splitByScript, textFitsTts,
} from '../claude-wt/say-helpers.js';

function sayCommands({ queue, getCfg, log }) {
  return {
    async 'claude-say'(payload) {
      const cfg = normalizeSayConfig(getCfg()?.say);
      if (!cfg.enabled) {
        log('say: отказ — озвучка выключена (claudeWt.say.enabled)', 'warn');
        return { ok: false, error: 'say disabled' };
      }
      const parsed = parseSayPayload(payload);
      if (!parsed.ok) {
        log(`say: отказ — ${parsed.error}`, 'warn');
        return { ok: false, error: parsed.error };
      }
      const { text, id } = parsed;
      const tts = () => ({ segments: splitByScript(text), voices: cfg.voices, text, id });
      let why = parsed.fallback ? parsed.why : null;
      let res;
      if (parsed.audio) {
        res = queue.enqueue({ audio: parsed.audio, text, id, fallback: textFitsTts(text) ? tts() : null });
        if (!res.ok && res.error === 'cannot write temp file' && textFitsTts(text)) {
          why = res.error;
          res = queue.enqueue(tts());
        }
      } else {
        res = queue.enqueue(tts());
      }
      if (!res.ok) {
        log(`say: отказ — ${res.error}`, 'warn');
        return { ok: false, error: res.error };
      }
      if (why) {
        log(`say: аудио не годится (${why}) — text читает SAPI`, 'warn');
        return { ok: true, queued: true, position: res.position, fallback: 'sapi', why };
      }
      return { ok: true, queued: true, position: res.position };
    },
  };
}

export { sayCommands };
