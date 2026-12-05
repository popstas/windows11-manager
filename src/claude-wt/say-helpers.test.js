import { describe, it, expect } from 'vitest';
import {
  MAX_SAY_CHARS, MAX_AUDIO_BYTES, MAX_SAY_BODY_BYTES, DEFAULT_VOICES,
  splitByScript, voiceChain, normalizeSayConfig, sniffAudio, parseAudio, parseSayPayload, textFitsTts, shortText,
} from './say-helpers.js';
import { CLAUDE_WT_DEFAULTS } from './daemon-helpers.js';
import { CLAUDE_CONFIG_FIELDS } from '../commands/claude-config-fields.js';

const join = (segments) => segments.map((s) => s.text).join('');

describe('splitByScript', () => {
  const cases = [
    ['Смержить PR #81?', [['ru', 'Смержить '], ['en', 'PR #81?']]],
    ['Запусти claude-wt say и проверь', [['ru', 'Запусти '], ['en', 'claude-wt say '], ['ru', 'и проверь']]],
    ['У тебя 5 задач, 3 в работе.', [['ru', 'У тебя 5 задач, 3 в работе.']]],
    ['Deploy to nb? Да или нет', [['en', 'Deploy to nb? '], ['ru', 'Да или нет']]],
    ['«PR» готов', [['en', '«PR» '], ['ru', 'готов']]],
    ['claude-wt-сессия', [['en', 'claude-wt-'], ['ru', 'сессия']]],
    ['  42: ответ', [['ru', '  42: ответ']]],
    ['Version 4.16.0 вышла', [['en', 'Version 4.16.0 '], ['ru', 'вышла']]],
  ];
  for (const [text, want] of cases) {
    it(JSON.stringify(text), () => {
      const got = splitByScript(text);
      expect(got.map((s) => [s.lang, s.text])).toEqual(want);
      expect(join(got)).toBe(text);
    });
  }

  it('без букв — один отрезок языка по умолчанию', () => {
    expect(splitByScript('42!')).toEqual([{ lang: 'ru', text: '42!' }]);
    expect(splitByScript('42!', { fallback: 'en' })).toEqual([{ lang: 'en', text: '42!' }]);
  });

  it('пустой текст — пусто', () => {
    expect(splitByScript('')).toEqual([]);
    expect(splitByScript(undefined)).toEqual([]);
  });

  it('текст не меняется: регистр, эмодзи, прочие письмена, переводы строк', () => {
    const text = 'ВАЖНО: Check THIS 🙂 — αβγ\nвторая строка';
    const got = splitByScript(text);
    expect(join(got)).toBe(text);
    expect(got.map((s) => s.lang)).toEqual(['ru', 'en', 'ru']);
  });

  it('соседние отрезки всегда разного языка', () => {
    const got = splitByScript('a б c д e ж 1 2 3 z');
    for (let i = 1; i < got.length; i += 1) expect(got[i].lang).not.toBe(got[i - 1].lang);
  });
});

describe('parseSayPayload', () => {
  it('объект и строка JSON', () => {
    expect(parseSayPayload({ text: 'Привет', id: 'q1' })).toEqual({ ok: true, text: 'Привет', id: 'q1', audio: null });
    expect(parseSayPayload('{"text":"Hi","id":7}')).toEqual({ ok: true, text: 'Hi', id: '7', audio: null });
    expect(parseSayPayload({ text: 'Hi' })).toEqual({ ok: true, text: 'Hi', id: '', audio: null });
  });

  it('текст не обрезается и не меняется', () => {
    expect(parseSayPayload({ text: '  Да?  ' }).text).toBe('  Да?  ');
  });

  it('отказы', () => {
    expect(parseSayPayload('{bad')).toEqual({ ok: false, error: 'bad json' });
    expect(parseSayPayload(null)).toEqual({ ok: false, error: 'bad body' });
    expect(parseSayPayload([1])).toEqual({ ok: false, error: 'bad body' });
    expect(parseSayPayload({})).toEqual({ ok: false, error: 'empty text' });
    expect(parseSayPayload({ text: '   ' })).toEqual({ ok: false, error: 'empty text' });
    expect(parseSayPayload({ text: 5 })).toEqual({ ok: false, error: 'empty text' });
  });

  it('предел — в символах, не в байтах', () => {
    expect(parseSayPayload({ text: 'ж'.repeat(MAX_SAY_CHARS) }).ok).toBe(true);
    expect(parseSayPayload({ text: 'ж'.repeat(MAX_SAY_CHARS + 1) })).toEqual({ ok: false, error: `text too long (max ${MAX_SAY_CHARS} chars)` });
  });
});

describe('голоса и выключатель', () => {
  it('по умолчанию включено, женская пара SAPI: Irina и Zira', () => {
    expect(DEFAULT_VOICES).toEqual({ ru: ['Irina'], en: ['Zira'] });
    expect(normalizeSayConfig(undefined)).toEqual({ enabled: true, voices: DEFAULT_VOICES });
    expect(normalizeSayConfig({ enabled: false }).enabled).toBe(false);
  });

  it('цепочка — строкой через запятую или массивом; пусто — умолчание', () => {
    expect(voiceChain(' Pavel , ,Irina ', ['x'])).toEqual(['Pavel', 'Irina']);
    expect(voiceChain(['Zira'], ['x'])).toEqual(['Zira']);
    expect(voiceChain('', ['x'])).toEqual(['x']);
    expect(normalizeSayConfig({ enVoices: 'David' }).voices).toEqual({ ru: DEFAULT_VOICES.ru, en: ['David'] });
  });

  it('умолчания совпадают в CLAUDE_WT_DEFAULTS.say и в полях настроек', () => {
    expect(normalizeSayConfig(CLAUDE_WT_DEFAULTS.say)).toEqual({ enabled: true, voices: DEFAULT_VOICES });
    const fields = CLAUDE_CONFIG_FIELDS.filter((f) => f.section === 'claudeWt.say');
    expect(fields.map((f) => f.key).sort()).toEqual(['enVoices', 'enabled', 'ruVoices']);
    for (const f of fields) expect(f.default).toBe(CLAUDE_WT_DEFAULTS.say[f.key]);
  });

  it('shortText — одна строка с многоточием', () => {
    expect(shortText('a\n b')).toBe('a b');
    expect(shortText('ж'.repeat(100), 5)).toBe('жжжжж…');
  });
});

const MP3 = Buffer.concat([Buffer.from('ID3\x04\x00', 'latin1'), Buffer.alloc(100, 1)]);
const MP3_FRAME = Buffer.concat([Buffer.from([0xff, 0xfb, 0x90, 0x64]), Buffer.alloc(100)]);
const WAV = Buffer.concat([Buffer.from('RIFF\x24\x00\x00\x00WAVEfmt ', 'latin1'), Buffer.alloc(100)]);
const b64 = (buf) => buf.toString('base64');

describe('аудио в теле', () => {
  it('подпись формата', () => {
    expect(sniffAudio(MP3)).toBe('mp3');
    expect(sniffAudio(MP3_FRAME)).toBe('mp3');
    expect(sniffAudio(WAV)).toBe('wav');
    expect(sniffAudio(Buffer.from('OggS....'))).toBe(null);
  });

  it('mp3 и wav принимаются, данные декодированы', () => {
    const mp3 = parseSayPayload({ text: 'Вопрос', id: 'q', audio: { format: 'mp3', data: b64(MP3) } });
    expect(mp3).toEqual({ ok: true, text: 'Вопрос', id: 'q', audio: { format: 'mp3', data: MP3 } });
    const wav = parseSayPayload({ audio: { format: 'wav', data: b64(WAV) } });
    expect(wav).toMatchObject({ ok: true, text: '', audio: { format: 'wav' } });
    expect(wav.audio.data.equals(WAV)).toBe(true);
  });

  it('base64 с переводами строк принимается', () => {
    const data = b64(MP3).replace(/(.{20})/g, '$1\n');
    expect(parseAudio({ format: 'mp3', data })).toMatchObject({ ok: true, format: 'mp3' });
  });

  it('с аудио текст не обязателен и не ограничен — он только для журнала', () => {
    expect(parseSayPayload({ text: 'ж'.repeat(MAX_SAY_CHARS + 10), audio: { format: 'mp3', data: b64(MP3) } }).ok).toBe(true);
  });

  it('отказы без текста: формат, пустые данные, не base64, не тот формат, кривой audio', () => {
    const err = (audio) => parseSayPayload({ text: '  ', audio }).error;
    expect(err({ format: 'ogg', data: b64(MP3) })).toBe('audio format must be mp3 or wav');
    expect(err({ data: b64(MP3) })).toBe('audio format must be mp3 or wav');
    expect(err({ format: 'mp3', data: '' })).toBe('no audio data');
    expect(err({ format: 'mp3' })).toBe('no audio data');
    expect(err({ format: 'mp3', data: 'не base64!' })).toBe('audio data is not base64');
    expect(err({ format: 'mp3', data: 'abc' })).toBe('audio data is not base64');
    expect(err({ format: 'mp3', data: b64(WAV) })).toBe('audio data is not mp3');
    expect(err({ format: 'wav', data: b64(MP3) })).toBe('audio data is not wav');
    expect(err({ format: 'mp3', data: b64(Buffer.from('hello world!')) })).toBe('audio data is not mp3');
    expect(err('mp3')).toBe('bad audio');
    expect(err([1])).toBe('bad audio');
  });

  it('кривое аудио при непустом тексте — откат на SAPI с причиной', () => {
    expect(parseSayPayload({ text: 'Смержить PR?', id: 'q', audio: { format: 'mp3', data: b64(WAV) } }))
      .toEqual({ ok: true, text: 'Смержить PR?', id: 'q', audio: null, fallback: 'sapi', why: 'audio data is not mp3' });
    expect(parseSayPayload({ text: 'Да?', audio: { format: 'ogg', data: 'AAAA' } }))
      .toMatchObject({ ok: true, audio: null, fallback: 'sapi', why: 'audio format must be mp3 or wav' });
    expect(parseSayPayload({ text: 'Да?', audio: { format: 'mp3', data: '%%%' } }).why).toBe('audio data is not base64');
  });

  it('кривое аудио и текст длиннее предела — отказ с обеими причинами', () => {
    expect(parseSayPayload({ text: 'ж'.repeat(MAX_SAY_CHARS + 1), audio: { format: 'mp3', data: '%%%' } }))
      .toEqual({ ok: false, error: `audio data is not base64; text too long for fallback (max ${MAX_SAY_CHARS} chars)` });
  });

  it('textFitsTts', () => {
    expect(textFitsTts('Да')).toBe(true);
    expect(textFitsTts(' ')).toBe(false);
    expect(textFitsTts('ж'.repeat(MAX_SAY_CHARS + 1))).toBe(false);
    expect(textFitsTts(undefined)).toBe(false);
  });

  it('слишком большое — отказ до декодирования и после', () => {
    const tooLarge = `audio too large (max ${MAX_AUDIO_BYTES} bytes)`;
    const big = Buffer.concat([MP3, Buffer.alloc(MAX_AUDIO_BYTES)]);
    expect(parseAudio({ format: 'mp3', data: b64(big) }).error).toBe(tooLarge);
    expect(parseAudio({ format: 'mp3', data: b64(MP3) }, { maxBytes: 50 }).error).toBe('audio too large (max 50 bytes)');
  });

  it('аудио на пределе влезает в предел тела http', () => {
    const body = JSON.stringify({ text: 'ж'.repeat(MAX_SAY_CHARS), id: 'x'.repeat(80), audio: { format: 'mp3', data: b64(Buffer.alloc(MAX_AUDIO_BYTES)) } });
    expect(Buffer.byteLength(body)).toBeLessThan(MAX_SAY_BODY_BYTES);
  });
});
