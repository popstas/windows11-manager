import { describe, it, expect, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { createWezterm, listedInDir } from './wezterm-cli.js';
import { pickPane } from './wezterm-screen.js';

// Настоящий wezterm здесь не запускается: execFile всегда подменён.
const ENV = { ProgramFiles: 'C:\\Program Files', USERPROFILE: 'C:\\Users\\demo', KEEP: '1' };
const EXE = 'C:\\Program Files\\WezTerm\\wezterm.exe';
const SOCK = 'C:\\Users\\demo\\.local\\share\\wezterm\\gui-sock-42';

/** Подменённый execFile: пишет вызовы и отвечает `reply(args)` → [err, stdout, stderr]. */
function setup({ reply = () => [null, '', ''], exists = () => true, ...over } = {}) {
  const calls = [];
  const execFile = vi.fn((file, args, options, done) => {
    const stdin = new EventEmitter();
    const call = { file, args, options, stdin, input: undefined };
    stdin.end = (text) => {
      call.input = text;
      queueMicrotask(() => {
        const answer = reply(args, call);
        if (answer) done(...answer);
      });
    };
    calls.push(call);
    return { stdin };
  });
  return { calls, execFile, wez: createWezterm({ execFile, env: ENV, exists, ...over }) };
}

const failed = (props, message = 'Command failed') => Object.assign(new Error(message), props);

describe('запуск wezterm cli', () => {
  it('list: программа, аргументы, сокет окна, без окна консоли и с таймаутом', async () => {
    const { wez, calls } = setup({ reply: () => [null, '[]', ''] });
    expect(await wez.list(42)).toEqual({ ok: true, out: '[]' });
    expect(calls).toHaveLength(1);
    expect(calls[0].file).toBe(EXE);
    expect(calls[0].args).toEqual(['cli', '--no-auto-start', 'list', '--format', 'json']);
    expect(calls[0].options).toMatchObject({ windowsHide: true, timeout: 2000, encoding: 'utf8' });
    expect(calls[0].options.env).toEqual({ ...ENV, WEZTERM_UNIX_SOCKET: SOCK });
  });

  it('в Program Files программы нет — берётся wezterm.exe из PATH', async () => {
    const { wez, calls } = setup({ exists: (file) => file !== EXE });
    await wez.list(42);
    expect(calls[0].file).toBe('wezterm.exe');
  });

  it('getText читает экран панели с escape-последовательностями', async () => {
    const { wez, calls } = setup({ reply: () => [null, 'экран', ''] });
    expect(await wez.getText(42, 3)).toEqual({ ok: true, out: 'экран' });
    expect(calls[0].args).toEqual(['cli', '--no-auto-start', 'get-text', '--escapes', '--pane-id', '3']);
  });

  it('send вставкой: в stdin ровно текст, без --no-paste', async () => {
    const { wez, calls } = setup();
    expect(await wez.send(42, 3, '1a ', { paste: true })).toEqual({ ok: true });
    expect(calls[0].args).toEqual(['cli', '--no-auto-start', 'send-text', '--pane-id', '3']);
    expect(calls[0].input).toBe('1a ');
  });

  it('send Enter: \\r с --no-paste', async () => {
    const { wez, calls } = setup();
    expect(await wez.send(42, 3, '\r', { paste: false })).toEqual({ ok: true });
    expect(calls[0].args).toEqual(['cli', '--no-auto-start', 'send-text', '--pane-id', '3', '--no-paste']);
    expect(calls[0].input).toBe('\r');
  });

  it('панель 0 — обычная панель единственного окна', async () => {
    const { wez, calls } = setup({
      reply: (args) => [null, args.includes('list') ? JSON.stringify([{ pane_id: 0, title: 'demo' }]) : '', ''],
    });
    const { pane } = pickPane((await wez.list(42)).out, ['demo']);
    expect((await wez.getText(42, pane)).ok).toBe(true);
    expect(await wez.send(42, pane, '1a ', { paste: true })).toEqual({ ok: true });
    expect(calls[2].args).toContain('0');
  });

  it('send запускает процесс сразу: активное окно проверено строкой выше', () => {
    // Любой await внутри send до запуска вернул бы зазор, в котором окно успеет
    // смениться.
    const { wez, execFile } = setup();
    wez.send(42, 0, '1a ', { paste: true });
    expect(execFile).toHaveBeenCalledTimes(1);
  });

  it('таймаут настраивается', async () => {
    const { wez, calls } = setup({ timeoutMs: 50 });
    await wez.list(42);
    expect(calls[0].options.timeout).toBe(50);
  });
});

describe('отказы wezterm cli', () => {
  it('нет сокета — отказ без запуска, текст точно не ушёл', async () => {
    const { wez, execFile } = setup({ exists: (file) => file !== SOCK });
    expect(await wez.list(42)).toEqual({ ok: false, reason: expect.stringContaining('42') });
    expect(await wez.send(42, 0, '1a ', { paste: true })).toEqual({
      ok: false, unknown: false, reason: expect.stringContaining('42'),
    });
    expect(execFile).not.toHaveBeenCalled();
  });

  it('нет программы (ENOENT) — unknown: false', async () => {
    const { wez } = setup({ reply: () => [failed({ code: 'ENOENT' }, 'spawn wezterm.exe ENOENT'), '', ''] });
    expect(await wez.send(42, 0, '1a ', { paste: true })).toMatchObject({ ok: false, unknown: false });
    expect(await wez.getText(42, 0)).toMatchObject({ ok: false });
  });

  it.each([
    ['таймаут', { killed: true, signal: 'SIGTERM', code: null }],
    ['сигнал', { killed: false, signal: 'SIGKILL', code: null }],
    ['ненулевой код', { killed: false, signal: null, code: 1 }],
    ['другая ошибка запуска', { code: 'EPERM' }],
  ])('%s у send-text — unknown: true, у чтения — просто отказ', async (_name, props) => {
    const { wez } = setup({ reply: () => [failed(props), '', 'придуманная причина\nвторая строка'] });
    expect(await wez.send(42, 0, '1a ', { paste: true })).toEqual({ ok: false, unknown: true, reason: expect.any(String) });
    const read = await wez.list(42);
    expect(read).toEqual({ ok: false, reason: expect.stringContaining('list') });
  });

  it('ошибка stdin не роняет службу, а отправка становится неясной', async () => {
    const { wez } = setup({
      reply: (args, call) => {
        call.stdin.emit('error', failed({ code: 'EPIPE' }, 'write EPIPE'));
        return [null, '', ''];
      },
    });
    expect(await wez.send(42, 0, '1a ', { paste: true })).toMatchObject({ ok: false, unknown: true });
    // Чтению в stdin ничего не нужно: его ошибка ответ не портит.
    expect(await wez.list(42)).toEqual({ ok: true, out: '' });
  });

  it('исключение при запуске — отказ, а не исключение наружу', async () => {
    const wez = createWezterm({ execFile: () => { throw new Error('сбой'); }, env: ENV, exists: () => true });
    expect(await wez.list(42)).toMatchObject({ ok: false });
    expect(await wez.send(42, 0, '1a ', { paste: true })).toMatchObject({ ok: false, unknown: true });
  });

  it('исключение при проверке файлов — тоже отказ', async () => {
    const { wez, execFile } = setup({ exists: () => { throw new Error('сбой'); } });
    expect(await wez.getText(42, 0)).toMatchObject({ ok: false });
    expect(await wez.send(42, 0, '1a ', { paste: true })).toMatchObject({ ok: false, unknown: false });
    expect(execFile).not.toHaveBeenCalled();
  });

  it.each([0, -1, 1.5, '42', null, undefined, NaN])('pid %s — отказ без запуска', async (pid) => {
    const { wez, execFile } = setup();
    expect(await wez.list(pid)).toMatchObject({ ok: false });
    expect(await wez.getText(pid, 0)).toMatchObject({ ok: false });
    expect(await wez.send(pid, 0, '1a ', { paste: true })).toMatchObject({ ok: false, unknown: false });
    expect(execFile).not.toHaveBeenCalled();
  });

  it.each([-1, 1.5, '0', null, undefined, NaN])('панель %s — отказ без запуска', async (pane) => {
    const { wez, execFile } = setup();
    expect(await wez.getText(42, pane)).toMatchObject({ ok: false });
    expect(await wez.send(42, pane, '1a ', { paste: true })).toMatchObject({ ok: false, unknown: false });
    expect(execFile).not.toHaveBeenCalled();
  });
});

describe('listedInDir', () => {
  it('находит сокет и файл по списку каталога, а не через stat', async () => {
    // На Windows сокет — точка повторной обработки, и stat на ней может
    // отказать, хотя сокет на месте. Список каталога от этого не зависит.
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wez-sock-'));
    const server = net.createServer();
    await new Promise((resolve) => server.listen(path.join(dir, 'gui-sock-42'), resolve));
    const stat = vi.spyOn(fs, 'statSync');
    const existsSync = vi.spyOn(fs, 'existsSync');
    expect(listedInDir(path.join(dir, 'gui-sock-42'))).toBe(true);
    expect(listedInDir(path.join(dir, 'gui-sock-4'))).toBe(false);
    expect(listedInDir(path.join(dir, 'нет', 'gui-sock-42'))).toBe(false);
    expect(stat).not.toHaveBeenCalled();
    expect(existsSync).not.toHaveBeenCalled();
    vi.restoreAllMocks();
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

describe('mail discovery', () => {
  it('releases the queue on discovery timeout and never spawns when the probe eventually finishes', async () => {
    let finish;
    const delayed = new Promise(resolve => { finish = resolve; });
    const { wez, calls } = setup({ existsAsync: file => file === SOCK ? true : delayed });
    expect(await wez.list(42, () => 10)).toMatchObject({ ok: false });
    finish(true);
    await new Promise(resolve => setImmediate(resolve));
    expect(calls).toHaveLength(0);
  });

  it.each(['expired', 'disconnected', 'live'])('uses async probes and rechecks the %s budget before spawn', async mode => {
    let left = 750;
    const exists = vi.fn(() => true);
    const existsAsync = vi.fn(async file => {
      await Promise.resolve();
      if (file === EXE) left = mode === 'live' ? 123 : mode === 'expired' ? -1 : 0;
      return true;
    });
    const { wez, calls } = setup({ exists, existsAsync });
    const result = await wez.list(42, () => left);
    expect(exists).not.toHaveBeenCalled();
    expect(existsAsync.mock.calls).toEqual([[SOCK], [EXE]]);
    expect(calls).toHaveLength(mode === 'live' ? 1 : 0);
    expect(result.ok).toBe(mode === 'live');
    if (mode === 'live') expect(calls[0].options.timeout).toBe(123);
  });
});
