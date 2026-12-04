import { describe, it, expect } from 'vitest';
import { EventEmitter } from 'node:events';
import { createWinInput, parseCombo, keysScript, crlf } from './win-input.js';

/** Подставной spawn: запоминает вызов и отвечает как PowerShell. */
function fakeSpawn({ out = 'ok', code = 0, err = '', fail = null, silent = false } = {}) {
  const calls = [];
  const spawn = (cmd, args, opts) => {
    if (fail) throw new Error(fail);
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    const call = { cmd, args, opts, stdin: '', killed: false };
    child.kill = () => { call.killed = true; };
    child.stdin = {
      on() {},
      end(data) {
        call.stdin = data;
        if (silent) return;
        setImmediate(() => {
          if (out) child.stdout.emit('data', out);
          if (err) child.stderr.emit('data', err);
          child.emit('close', code);
        });
      },
    };
    calls.push(call);
    return child;
  };
  return { spawn, calls };
}

const scriptOf = (call) => Buffer.from(call.args.at(-1), 'base64').toString('utf16le');

describe('parseCombo', () => {
  it('модификаторы и клавиша', () => {
    expect(parseCombo('ctrl+space')).toEqual({ mods: [0x11], key: 0x20 });
    expect(parseCombo(' Ctrl + Alt + F9 ')).toEqual({ mods: [0x11, 0x12], key: 0x78 });
    expect(parseCombo('win+h')).toEqual({ mods: [0x5b], key: 0x48 });
    expect(parseCombo('f24')).toEqual({ mods: [], key: 0x87 });
    expect(parseCombo('shift+7')).toEqual({ mods: [0x10], key: 0x37 });
  });

  it('мусор — комбинации нет', () => {
    for (const bad of ['', '  ', null, 42, 'ctrl+', 'ctrl+ctrl+a', 'hyper+a', 'ctrl+space+a', 'f25', 'ctrl+ab', '+a', 'ctrl']) {
      expect(parseCombo(bad), String(bad)).toBeNull();
    }
  });
});

describe('keysScript', () => {
  it('проверка переднего окна перед нажатием, отпускание в обратном порядке', () => {
    const script = keysScript({ mods: [0x11, 0x12], key: 0x20 }, 123456);
    const fg = script.indexOf('-ne 123456');
    const firstKey = script.indexOf('keybd_event(17, 0, 0');
    expect(fg).toBeGreaterThan(0);
    expect(firstKey).toBeGreaterThan(fg);
    const ups = [...script.matchAll(/keybd_event\((\d+), 0, 2,/g)].map((m) => Number(m[1]));
    expect(ups).toEqual([0x20, 0x12, 0x11]);
  });

  it('нечисловое — отказ, в скрипт не попадает', () => {
    expect(() => keysScript({ mods: ['1; calc'], key: 0x20 }, 1)).toThrow();
    expect(() => keysScript({ mods: [], key: 0x20 }, '1; calc')).toThrow();
  });
});

describe('createWinInput.copy', () => {
  it('кириллица и переводы строк — base64 в stdin, скрипт — EncodedCommand', async () => {
    const { spawn, calls } = fakeSpawn();
    const text = 'Привет, мир\nвторая строка\r\nтретья «ёж»';
    expect(await createWinInput({ spawn }).copy(text)).toEqual({ ok: true });
    const [call] = calls;
    expect(call.cmd).toBe('powershell.exe');
    expect(call.args).toContain('-STA');
    expect(call.args.at(-2)).toBe('-EncodedCommand');
    expect(call.opts.windowsHide).toBe(true);
    // На проводе только ASCII, текст восстанавливается без потерь.
    expect(call.stdin).toMatch(/^[A-Za-z0-9+/=]+$/);
    expect(Buffer.from(call.stdin, 'base64').toString('utf8')).toBe(crlf(text));
    expect(scriptOf(call)).toContain('Clipboard]::SetDataObject');
    expect(scriptOf(call)).not.toContain('Привет');
  });

  it('ошибка PowerShell — ok: false с причиной', async () => {
    const { spawn } = fakeSpawn({ out: '', code: 1, err: 'boom\nmore' });
    expect(await createWinInput({ spawn }).copy('x')).toEqual({ ok: false, reason: 'код 1: boom' });
  });

  it('spawn бросил — ok: false', async () => {
    const { spawn } = fakeSpawn({ fail: 'ENOENT' });
    expect(await createWinInput({ spawn }).copy('x')).toEqual({ ok: false, reason: 'ENOENT' });
  });

  it('молчит дольше срока — процесс снят, ok: false', async () => {
    const { spawn, calls } = fakeSpawn({ silent: true });
    const res = await createWinInput({ spawn, timeoutMs: 10 }).copy('x');
    expect(res.ok).toBe(false);
    expect(calls[0].killed).toBe(true);
  });
});

describe('createWinInput.sendKeys', () => {
  it('нажато', async () => {
    const { spawn, calls } = fakeSpawn();
    expect(await createWinInput({ spawn }).sendKeys({ mods: [0x11], key: 0x20 }, 77)).toEqual({ ok: true });
    expect(scriptOf(calls[0])).toContain('-ne 77');
  });

  it('переднее окно сменилось — ничего не нажато', async () => {
    const { spawn } = fakeSpawn({ out: 'foreground' });
    expect(await createWinInput({ spawn }).sendKeys({ mods: [0x11], key: 0x20 }, 77))
      .toEqual({ ok: false, foreground: false, reason: 'переднее окно сменилось' });
  });

  it('своя граница времени у комбинации', async () => {
    const { spawn, calls } = fakeSpawn({ silent: true });
    const res = await createWinInput({ spawn, keysTimeoutMs: 10 }).sendKeys({ mods: [], key: 0x20 }, 1);
    expect(res).toEqual({ ok: false, reason: 'powershell не ответил за 10 мс' });
    expect(calls[0].killed).toBe(true);
  });

  it('кривая комбинация — PowerShell не запускается', async () => {
    const { spawn, calls } = fakeSpawn();
    expect((await createWinInput({ spawn }).sendKeys({ mods: [], key: 'x' }, 77)).ok).toBe(false);
    expect(calls).toHaveLength(0);
  });
});
