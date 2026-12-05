import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  createSayQueue, createSapiSpeaker, createMediaPlayer, SPEAK_SCRIPT, PLAY_SCRIPT, REQUEST_ENV, FILE_ENV,
} from './say-queue.js';

let dir;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'say-queue-')); });
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

/**
 * Фейковые синтезатор и проигрыватель с общим журналом вызовов: каждое
 * чтение ждёт ручного `finish()`. Проигрыватель запоминает содержимое файла
 * на момент проигрывания.
 */
function fakeSpeaker() {
  const calls = [];
  let active = 0;
  let maxActive = 0;
  const start = (call) => {
    active += 1;
    maxActive = Math.max(maxActive, active);
    return new Promise((resolve, reject) => {
      calls.push({
        ...call,
        finish: (out = '') => { active -= 1; resolve(out); },
        fail: (e) => { active -= 1; reject(e); },
      });
    });
  };
  return {
    calls,
    get maxActive() { return maxActive; },
    speak: (req) => start({ req }),
    play: (file) => start({ file, bytes: fs.readFileSync(file) }),
  };
}

const makeQueue = (fake, extra = {}) => createSayQueue({ speaker: fake, player: fake, dir, ...extra });

const job = (text) => ({ segments: [{ lang: 'ru', text }], voices: { ru: ['Irina'], en: ['Zira'] }, text, id: text });
const tick = () => new Promise((r) => setImmediate(r));

describe('createSayQueue', () => {
  it('по порядку, без наложений; позиция считает звучащее', async () => {
    const speaker = fakeSpeaker();
    const q = makeQueue(speaker);
    expect(q.enqueue(job('один'))).toEqual({ ok: true, position: 1 });
    expect(q.enqueue(job('два'))).toEqual({ ok: true, position: 2 });
    expect(q.enqueue(job('три'))).toEqual({ ok: true, position: 3 });
    await tick();
    expect(speaker.calls.map((c) => c.req.segments[0].text)).toEqual(['один']);
    speaker.calls[0].finish();
    await tick();
    expect(speaker.calls.map((c) => c.req.segments[0].text)).toEqual(['один', 'два']);
    speaker.calls[1].finish();
    await tick();
    speaker.calls[2].finish();
    await q.idle();
    expect(speaker.calls.map((c) => c.req.segments[0].text)).toEqual(['один', 'два', 'три']);
    expect(speaker.maxActive).toBe(1);
    expect(q.size()).toBe(0);
    expect(q.enqueue(job('снова'))).toEqual({ ok: true, position: 1 });
  });

  it('голоса уходят синтезатору вместе с отрезками', async () => {
    const speaker = fakeSpeaker();
    const q = makeQueue(speaker);
    q.enqueue(job('a'));
    await tick();
    expect(speaker.calls[0].req).toEqual({ segments: [{ lang: 'ru', text: 'a' }], voices: { ru: ['Irina'], en: ['Zira'] } });
  });

  it('ошибка синтеза в журнал, очередь идёт дальше', async () => {
    const speaker = fakeSpeaker();
    const log = vi.fn();
    const q = makeQueue(speaker, { log });
    q.enqueue(job('a'));
    q.enqueue(job('b'));
    await tick();
    speaker.calls[0].fail(new Error('boom'));
    await tick();
    expect(speaker.calls).toHaveLength(2);
    speaker.calls[1].finish('voices ru=Irina en=Zira');
    await q.idle();
    expect(log).toHaveBeenCalledWith(expect.stringContaining('boom'), 'error');
    expect(log).toHaveBeenCalledWith(expect.stringContaining('voices ru=Irina en=Zira'));
  });

  it('полная очередь — отказ', () => {
    const q = makeQueue(fakeSpeaker(), { maxQueue: 2 });
    q.enqueue(job('a'));
    q.enqueue(job('b'));
    expect(q.enqueue(job('c'))).toEqual({ ok: false, error: 'queue full' });
  });

  it('clear снимает ждущих, звучащее дочитывает', async () => {
    const speaker = fakeSpeaker();
    const q = makeQueue(speaker);
    q.enqueue(job('a'));
    q.enqueue(job('b'));
    await tick();
    q.clear();
    speaker.calls[0].finish();
    await q.idle();
    expect(speaker.calls).toHaveLength(1);
  });
});

function fakeSpawn(exitCode = 0, { stdout = '', stderr = '' } = {}) {
  const calls = [];
  const spawn = (cmd, args, opts) => {
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.kill = vi.fn();
    calls.push({ cmd, args, opts, child });
    setImmediate(() => {
      if (stdout) child.stdout.emit('data', Buffer.from(stdout));
      if (stderr) child.stderr.emit('data', Buffer.from(stderr));
      child.emit('close', exitCode, null);
    });
    return child;
  };
  return { spawn, calls };
}

describe('createSayQueue: готовое аудио', () => {
  const MP3 = Buffer.from('ID3-mp3-bytes');
  const WAV = Buffer.from('RIFF----WAVE-bytes');

  it('пишет временный файл, играет по порядку вперемешку с синтезом, файл удаляется', async () => {
    const fake = fakeSpeaker();
    const q = makeQueue(fake);
    expect(q.enqueue({ audio: { format: 'mp3', data: MP3 }, text: 'первый', id: 'a' })).toEqual({ ok: true, position: 1 });
    expect(q.enqueue(job('второй'))).toEqual({ ok: true, position: 2 });
    expect(q.enqueue({ audio: { format: 'wav', data: WAV }, id: 'c' })).toEqual({ ok: true, position: 3 });
    await tick();
    expect(fs.readdirSync(dir)).toHaveLength(2);
    const first = fake.calls[0];
    expect(first.file.startsWith(dir)).toBe(true);
    expect(first.file.endsWith('.mp3')).toBe(true);
    expect(first.bytes.equals(MP3)).toBe(true);
    first.finish();
    await tick();
    expect(fs.existsSync(first.file)).toBe(false);
    expect(fake.calls[1].req.segments[0].text).toBe('второй');
    fake.calls[1].finish();
    await tick();
    expect(fake.calls[2].file.endsWith('.wav')).toBe(true);
    expect(fake.calls[2].bytes.equals(WAV)).toBe(true);
    fake.calls[2].finish();
    await q.idle();
    expect(fake.maxActive).toBe(1);
    expect(fs.readdirSync(dir)).toEqual([]);
  });

  it('файл удаляется и после ошибки проигрывателя', async () => {
    const fake = fakeSpeaker();
    const log = vi.fn();
    const q = makeQueue(fake, { log });
    q.enqueue({ audio: { format: 'mp3', data: MP3 } });
    await tick();
    fake.calls[0].fail(new Error('cannot open media'));
    await q.idle();
    expect(fs.readdirSync(dir)).toEqual([]);
    expect(log).toHaveBeenCalledWith(expect.stringContaining('cannot open media'), 'error');
  });

  it('плеер упал — тот же текст читает синтезатор, до следующего сообщения', async () => {
    const fake = fakeSpeaker();
    const log = vi.fn();
    const q = makeQueue(fake, { log });
    const fallback = { segments: [{ lang: 'ru', text: 'Вопрос' }], voices: { ru: ['Irina'], en: ['Zira'] }, text: 'x', id: 'y' };
    q.enqueue({ audio: { format: 'mp3', data: MP3 }, text: 'Вопрос', fallback });
    q.enqueue(job('следующий'));
    await tick();
    fake.calls[0].fail(new Error('cannot open media'));
    await tick();
    expect(fake.calls[1].req).toEqual({ segments: fallback.segments, voices: fallback.voices });
    expect(fake.calls).toHaveLength(2);
    fake.calls[1].finish('voices ru=Irina en=Zira');
    await tick();
    expect(fake.calls[2].req.segments[0].text).toBe('следующий');
    fake.calls[2].finish();
    await q.idle();
    expect(fake.maxActive).toBe(1);
    expect(fs.readdirSync(dir)).toEqual([]);
    expect(log).toHaveBeenCalledWith(expect.stringContaining('через SAPI вместо аудио'));
  });

  it('плеер упал, без fallback — синтезатор не зовётся', async () => {
    const fake = fakeSpeaker();
    const q = makeQueue(fake);
    q.enqueue({ audio: { format: 'mp3', data: MP3 } });
    await tick();
    fake.calls[0].fail(new Error('boom'));
    await q.idle();
    expect(fake.calls).toHaveLength(1);
  });

  it('clear удаляет файлы ждущих', async () => {
    const fake = fakeSpeaker();
    const q = makeQueue(fake);
    q.enqueue({ audio: { format: 'mp3', data: MP3 } });
    q.enqueue({ audio: { format: 'mp3', data: MP3 } });
    await tick();
    q.clear();
    expect(fs.readdirSync(dir)).toHaveLength(1);
    fake.calls[0].finish();
    await q.idle();
    expect(fs.readdirSync(dir)).toEqual([]);
    expect(fake.calls).toHaveLength(1);
  });

  it('на старте убирает аудио, оставшееся от упавшего процесса, чужое не трогает', () => {
    fs.writeFileSync(path.join(dir, 'old.mp3'), 'x');
    fs.writeFileSync(path.join(dir, 'old.wav'), 'x');
    fs.writeFileSync(path.join(dir, 'keep.txt'), 'x');
    makeQueue(fakeSpeaker());
    expect(fs.readdirSync(dir)).toEqual(['keep.txt']);
  });

  it('файл не записался — отказ, очередь не тронута', () => {
    const q = makeQueue(fakeSpeaker(), { dir: path.join(dir, 'file-not-dir') });
    fs.writeFileSync(path.join(dir, 'file-not-dir'), 'x');
    expect(q.enqueue({ audio: { format: 'mp3', data: MP3 } })).toEqual({ ok: false, error: 'cannot write temp file' });
    expect(q.size()).toBe(0);
  });
});

describe('createMediaPlayer', () => {
  it('скрытый powershell с WPF MediaPlayer, путь — в окружении', async () => {
    const { spawn, calls } = fakeSpawn(0, { stdout: 'played 2033 ms' });
    expect(await createMediaPlayer({ spawn }).play('C:\\Temp\\a b.mp3')).toBe('played 2033 ms');
    const [{ cmd, args, opts }] = calls;
    expect(cmd).toBe('powershell.exe');
    expect(Buffer.from(args.at(-1), 'base64').toString('utf16le')).toBe(PLAY_SCRIPT);
    expect(opts.windowsHide).toBe(true);
    expect(opts.env[FILE_ENV]).toBe('C:\\Temp\\a b.mp3');
    expect([...PLAY_SCRIPT].every((c) => c.charCodeAt(0) < 128)).toBe(true);
    expect(PLAY_SCRIPT).toContain('System.Windows.Media.MediaPlayer');
  });

  it('не открылось — отказ', async () => {
    const { spawn } = fakeSpawn(2, { stderr: 'cannot open media' });
    await expect(createMediaPlayer({ spawn }).play('x.mp3')).rejects.toThrow(/exit 2: cannot open media/);
  });
});

describe('createSapiSpeaker', () => {
  const req = { segments: [{ lang: 'ru', text: 'Смержить ' }, { lang: 'en', text: 'PR #81?' }], voices: { ru: ['Irina'], en: ['Zira'] } };

  it('скрытый powershell, скрипт в -EncodedCommand, запрос — JSON в окружении', async () => {
    const { spawn, calls } = fakeSpawn(0, { stdout: 'voices ru=Microsoft Irina Desktop en=Microsoft Zira Desktop\r\n' });
    const out = await createSapiSpeaker({ spawn }).speak(req);
    expect(out).toBe('voices ru=Microsoft Irina Desktop en=Microsoft Zira Desktop');
    const [{ cmd, args, opts }] = calls;
    expect(cmd).toBe('powershell.exe');
    expect(args.slice(0, -1)).toEqual(['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand']);
    expect(Buffer.from(args.at(-1), 'base64').toString('utf16le')).toBe(SPEAK_SCRIPT);
    expect(opts.windowsHide).toBe(true);
    expect(JSON.parse(opts.env[REQUEST_ENV])).toEqual(req);
  });

  it('скрипт только ASCII и читает весь текст одним Speak с голосом на отрезок', () => {
    expect([...SPEAK_SCRIPT].every((c) => c.charCodeAt(0) < 128)).toBe(true);
    expect(SPEAK_SCRIPT).toContain('System.Speech');
    expect(SPEAK_SCRIPT).toContain('StartVoice');
    expect(SPEAK_SCRIPT.match(/\.Speak\(/g)).toHaveLength(1);
  });

  it('код выхода не 0 — отказ с stderr', async () => {
    const { spawn } = fakeSpawn(1, { stderr: 'no voice' });
    await expect(createSapiSpeaker({ spawn }).speak(req)).rejects.toThrow(/exit 1: no voice/);
  });

  it('spawn бросил — отказ', async () => {
    const spawn = () => { throw new Error('ENOENT'); };
    await expect(createSapiSpeaker({ spawn }).speak(req)).rejects.toThrow('ENOENT');
  });
});
