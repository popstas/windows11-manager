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
 * Конфиг (`claudeWt.say`) читается на каждую просьбу: выключатель в окне
 * настроек действует без перезапуска службы.
 */
import { normalizeSayConfig, parseSayPayload, splitByScript } from '../claude-wt/say-helpers.js';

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
      const res = queue.enqueue(parsed.audio
        ? { audio: parsed.audio, text: parsed.text, id: parsed.id }
        : { segments: splitByScript(parsed.text), voices: cfg.voices, text: parsed.text, id: parsed.id });
      if (!res.ok) {
        log(`say: отказ — ${res.error}`, 'warn');
        return { ok: false, error: res.error };
      }
      return { ok: true, queued: true, position: res.position };
    },
  };
}

export { sayCommands };
