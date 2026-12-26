import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { readState, writeState, pruneStateFile } from './state.js';
import { emptyState } from './state-helpers.js';

let dir;
let filePath;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-wt-state-'));
  filePath = path.join(dir, 'state.json');
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('writeState / readState round-trip', () => {
  it('writes then reads back the same state', () => {
    const state = {
      version: 1,
      slots: {
        s1: { titles: ['a'], cwd: '/p', bounds: { x: 0, y: 0, width: 10, height: 10 }, desktop: 1, focusedAt: 0, unreadAt: 0, lastSeen: 5 },
      },
      marks: {},
      lastLayout: ['s1'],
      updated: 5,
    };
    writeState(filePath, state);
    expect(readState(filePath)).toEqual(state);
  });

  it('creates a missing parent directory', () => {
    const nested = path.join(dir, 'nested', 'sub', 'state.json');
    writeState(nested, emptyState());
    expect(fs.existsSync(nested)).toBe(true);
  });
});

describe('writeState atomicity', () => {
  const original = {
    version: 1,
    slots: { s1: { titles: ['a'], cwd: '/p', bounds: { x: 1, y: 2, width: 30, height: 40 }, desktop: 1, focusedAt: 0, unreadAt: 0, lastSeen: 5 } },
    marks: {},
    lastLayout: ['s1'],
    updated: 5,
  };
  const next = { ...original, lastLayout: [], updated: 9 };

  it('leaves the previous state readable when the write dies at the rename', () => {
    writeState(filePath, original);
    // Пишем во временный файл и переименовываем поверх цели именно ради этого:
    // упавшая запись не должна оставить на месте state.json обрубок. Прямой
    // writeFileSync(filePath) провалит этот тест — он не бросит на rename и
    // затрёт файл наполовину записанным состоянием.
    const rename = vi.spyOn(fs, 'renameSync').mockImplementation(() => { throw new Error('EPERM'); });
    try {
      expect(() => writeState(filePath, next)).toThrow(/EPERM/);
    } finally {
      rename.mockRestore();
    }
    expect(readState(filePath)).toEqual(original);
  });

  it('flushes the temp file to disk before renaming it over the target', () => {
    // Переименование журналируется, данные — нет: без fsync выключение питания
    // оставляет нулевой или порванный файл, а вместе с ним теряется lastLayout,
    // ради которого атомарная запись и заводилась.
    const calls = [];
    const fsync = vi.spyOn(fs, 'fsyncSync').mockImplementation(fd => calls.push(['fsync', fd]));
    const rename = vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => calls.push(['rename', from, to]));
    try {
      writeState(filePath, original);
    } finally {
      fsync.mockRestore();
      rename.mockRestore();
    }
    expect(calls.map(c => c[0])).toEqual(['fsync', 'rename']);
  });
});

describe('readState corruption recovery', () => {
  it('returns emptyState and moves invalid JSON to .bak, preserving the original bytes', () => {
    const garbage = '{ not valid json';
    fs.writeFileSync(filePath, garbage);
    const state = readState(filePath);
    expect(state).toEqual(emptyState());
    expect(fs.existsSync(filePath)).toBe(false);
    expect(fs.existsSync(`${filePath}.bak`)).toBe(true);
    expect(fs.readFileSync(`${filePath}.bak`, 'utf8')).toBe(garbage);
  });

  it('returns emptyState without creating anything for a nonexistent path', () => {
    const missing = path.join(dir, 'does-not-exist.json');
    expect(readState(missing)).toEqual(emptyState());
    expect(fs.existsSync(missing)).toBe(false);
    expect(fs.existsSync(`${missing}.bak`)).toBe(false);
  });

  it('returns emptyState for a structurally invalid but parseable file', () => {
    fs.writeFileSync(filePath, JSON.stringify({ version: 99 }));
    expect(readState(filePath)).toEqual(emptyState());
  });
});

describe('readState с cached — кеш по mtime и размеру', () => {
  const slot = { titles: ['a'], cwd: '/p', bounds: { x: 0, y: 0, width: 10, height: 10 }, desktop: 1, focusedAt: 0, unreadAt: 0, lastSeen: 5 };
  const write = (updated) => writeState(filePath, {
    version: 1, slots: { s1: slot }, marks: {}, lastLayout: ['s1'], updated,
  });
  // Явный mtime: два теста записи подряд не должны зависеть от точности часов.
  const stamp = (sec) => fs.utimesSync(filePath, sec, sec);
  const read = () => readState(filePath, { cached: true });
  afterEach(() => vi.restoreAllMocks());

  it('неизменный файл второй раз не разбирается, результат тот же, что без кеша', () => {
    write(1);
    const first = read();
    expect(first).toEqual(readState(filePath));
    const parse = vi.spyOn(JSON, 'parse');
    expect(read()).toBe(first);
    expect(parse).not.toHaveBeenCalled();
  });

  it('другой mtime при том же размере — разбирается заново', () => {
    write(1);
    stamp(1000);
    read();
    write(2);
    stamp(2000);
    expect(read().updated).toBe(2);
  });

  it('другой размер при том же mtime — разбирается заново', () => {
    write(1);
    stamp(1000);
    read();
    write(12345);
    stamp(1000);
    expect(read().updated).toBe(12345);
  });

  it('без cached читает файл каждый раз и отдаёт свой объект', () => {
    write(1);
    const first = read();
    expect(readState(filePath)).not.toBe(first);
  });

  it('битый файл после хорошего — как без кеша: .bak и пустое состояние', () => {
    write(1);
    read();
    fs.writeFileSync(filePath, '{ broken');
    vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(read()).toEqual(emptyState());
    expect(fs.readFileSync(`${filePath}.bak`, 'utf8')).toBe('{ broken');
    expect(read()).toEqual(emptyState());
  });

  it('пропавший файл — пустое состояние, вернувшийся — читается', () => {
    write(1);
    read();
    fs.rmSync(filePath);
    expect(read()).toEqual(emptyState());
    write(777);
    expect(read().updated).toBe(777);
  });
});

describe('pruneStateFile', () => {
  const DAY = 24 * 3600;
  const slot = (lastSeen) => ({
    titles: ['a'], cwd: '/p', bounds: { x: 0, y: 0, width: 10, height: 10 }, desktop: 1, focusedAt: 0, unreadAt: 0, lastSeen,
  });
  const NOW = Math.floor(Date.now() / 1000);
  const old = { version: 1, slots: { fresh: slot(NOW), stale: slot(NOW - 8 * DAY) }, marks: {}, lastLayout: [], updated: 1 };
  const backup = () => `${filePath}.before-prune`;
  afterEach(() => vi.restoreAllMocks());

  it('перед удалением кладёт копию файла рядом и пишет одну строку в журнал', () => {
    writeState(filePath, old);
    const original = fs.readFileSync(filePath, 'utf8');
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const next = pruneStateFile(filePath, readState(filePath));
    expect(Object.keys(next.slots)).toEqual(['fresh']);
    expect(fs.readFileSync(backup(), 'utf8')).toBe(original);
    expect(log.mock.calls).toEqual([['[claude-wt] pruned 1 slot(s) not seen for 7 days, 1 left']]);
    // Сам файл состояния не пишет: это дело демона.
    expect(fs.readFileSync(filePath, 'utf8')).toBe(original);
  });

  it('копия делается один раз: следующая чистка её не затирает', () => {
    writeState(filePath, old);
    fs.writeFileSync(backup(), 'первая');
    vi.spyOn(console, 'log').mockImplementation(() => {});
    expect(Object.keys(pruneStateFile(filePath, readState(filePath)).slots)).toEqual(['fresh']);
    expect(fs.readFileSync(backup(), 'utf8')).toBe('первая');
  });

  it('убирать нечего — тот же объект, ни копии, ни строки', () => {
    writeState(filePath, { ...old, slots: { fresh: slot(NOW) } });
    const log = vi.spyOn(console, 'log');
    const state = readState(filePath);
    expect(pruneStateFile(filePath, state)).toBe(state);
    expect(fs.existsSync(backup())).toBe(false);
    expect(log).not.toHaveBeenCalled();
  });

  it('копия не вышла — ничего не удаляет', () => {
    writeState(filePath, old);
    vi.spyOn(fs, 'copyFileSync').mockImplementation(() => { throw Object.assign(new Error('disk full'), { code: 'ENOSPC' }); });
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const state = readState(filePath);
    expect(pruneStateFile(filePath, state)).toBe(state);
    expect(error).toHaveBeenCalledOnce();
  });
});
