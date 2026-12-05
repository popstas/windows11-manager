import { describe, it, expect, vi } from 'vitest';
import { sayCommands } from './say-commands.js';

function setup(say = {}) {
  const cfg = { say };
  const queue = { enqueue: vi.fn(() => ({ ok: true, position: 1 })) };
  const log = vi.fn();
  const cmd = sayCommands({ queue, getCfg: () => cfg, log })['claude-say'];
  return { cfg, queue, log, cmd };
}

describe('claude-say', () => {
  it('валидное тело — в очередь, ответ сразу с позицией', async () => {
    const { queue, cmd } = setup();
    queue.enqueue.mockReturnValueOnce({ ok: true, position: 2 });
    expect(await cmd({ text: 'Смержить PR #81?', id: 'q1' })).toEqual({ ok: true, queued: true, position: 2 });
    expect(queue.enqueue).toHaveBeenCalledWith({
      segments: [{ lang: 'ru', text: 'Смержить ' }, { lang: 'en', text: 'PR #81?' }],
      voices: { ru: ['Irina'], en: ['Zira'] },
      text: 'Смержить PR #81?',
      id: 'q1',
    });
  });

  it('голоса из конфига', async () => {
    const { queue, cmd } = setup({ ruVoices: 'Pavel', enVoices: 'David, Zira' });
    await cmd({ text: 'x' });
    expect(queue.enqueue.mock.calls[0][0].voices).toEqual({ ru: ['Pavel'], en: ['David', 'Zira'] });
  });

  it('невалидное и длинное тело — отказ, очередь не тронута', async () => {
    const { queue, cmd } = setup();
    expect(await cmd({})).toEqual({ ok: false, error: 'empty text' });
    expect(await cmd({ text: 'ж'.repeat(2001) })).toEqual({ ok: false, error: 'text too long (max 2000 chars)' });
    expect(await cmd('{oops')).toEqual({ ok: false, error: 'bad json' });
    expect(queue.enqueue).not.toHaveBeenCalled();
  });

  it('выключатель: выключено — say disabled; включение действует без перезапуска', async () => {
    const { cfg, queue, cmd } = setup({ enabled: false });
    expect(await cmd({ text: 'Привет' })).toEqual({ ok: false, error: 'say disabled' });
    expect(queue.enqueue).not.toHaveBeenCalled();
    cfg.say.enabled = true;
    expect(await cmd({ text: 'Привет' })).toEqual({ ok: true, queued: true, position: 1 });
  });

  it('с аудио — в очередь аудио, без разбивки и голосов', async () => {
    const { queue, cmd } = setup();
    const mp3 = Buffer.concat([Buffer.from('ID3'), Buffer.alloc(20, 7)]);
    const wav = Buffer.concat([Buffer.from('RIFF\0\0\0\0WAVE'), Buffer.alloc(20)]);
    expect(await cmd({ text: 'Вопрос', id: 'q2', audio: { format: 'mp3', data: mp3.toString('base64') } }))
      .toEqual({ ok: true, queued: true, position: 1 });
    // Текст есть — запасное чтение на случай, если упадёт проигрыватель.
    expect(queue.enqueue).toHaveBeenLastCalledWith({
      audio: { format: 'mp3', data: mp3 },
      text: 'Вопрос',
      id: 'q2',
      fallback: { segments: [{ lang: 'ru', text: 'Вопрос' }], voices: { ru: ['Irina'], en: ['Zira'] }, text: 'Вопрос', id: 'q2' },
    });
    await cmd({ audio: { format: 'wav', data: wav.toString('base64') } });
    expect(queue.enqueue.mock.calls[1][0]).toMatchObject({ audio: { format: 'wav' }, text: '', fallback: null });
  });

  it('кривое аудио при тексте — text читает SAPI, ответ говорит о подмене', async () => {
    const { queue, log, cmd } = setup();
    expect(await cmd({ text: 'Смержить PR?', id: 'q3', audio: { format: 'mp3', data: '%%%' } }))
      .toEqual({ ok: true, queued: true, position: 1, fallback: 'sapi', why: 'audio data is not base64' });
    expect(queue.enqueue).toHaveBeenCalledWith({
      segments: [{ lang: 'ru', text: 'Смержить ' }, { lang: 'en', text: 'PR?' }],
      voices: { ru: ['Irina'], en: ['Zira'] },
      text: 'Смержить PR?',
      id: 'q3',
    });
    expect(log).toHaveBeenCalledWith(expect.stringContaining('audio data is not base64'), 'warn');
  });

  it('кривое аудио без текста — отказ, очередь не тронута', async () => {
    const { queue, cmd } = setup();
    expect(await cmd({ audio: { format: 'ogg', data: 'AAAA' } }))
      .toEqual({ ok: false, error: 'audio format must be mp3 or wav' });
    expect(await cmd({ text: '', audio: { format: 'mp3', data: '%%%' } }))
      .toEqual({ ok: false, error: 'audio data is not base64' });
    expect(queue.enqueue).not.toHaveBeenCalled();
  });

  it('временный файл не записался — text читает SAPI', async () => {
    const { queue, cmd } = setup();
    queue.enqueue.mockReturnValueOnce({ ok: false, error: 'cannot write temp file' });
    const mp3 = Buffer.concat([Buffer.from('ID3'), Buffer.alloc(20, 7)]);
    expect(await cmd({ text: 'Да?', audio: { format: 'mp3', data: mp3.toString('base64') } }))
      .toEqual({ ok: true, queued: true, position: 1, fallback: 'sapi', why: 'cannot write temp file' });
    expect(queue.enqueue).toHaveBeenCalledTimes(2);
    expect(queue.enqueue.mock.calls[1][0]).toMatchObject({ segments: [{ lang: 'ru', text: 'Да?' }] });
  });

  it('выключено — say disabled и для аудио', async () => {
    const { cmd } = setup({ enabled: false });
    expect(await cmd({ audio: { format: 'mp3', data: 'SUQz' } })).toEqual({ ok: false, error: 'say disabled' });
  });

  it('полная очередь — отказ', async () => {
    const { queue, cmd } = setup();
    queue.enqueue.mockReturnValueOnce({ ok: false, error: 'queue full' });
    expect(await cmd({ text: 'a' })).toEqual({ ok: false, error: 'queue full' });
  });
});
