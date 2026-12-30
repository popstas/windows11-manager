import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { snoozedUntil } from './snooze-wakes.js';

const NOW = 1_700_000_000;

describe('snoozedUntil', () => {
  let dir;
  let file;
  let mtime;

  // mtime ставится руками: две записи подряд могут получить один и тот же.
  const write = (body) => {
    fs.writeFileSync(file, typeof body === 'string' ? body : JSON.stringify(body));
    mtime += 10;
    fs.utimesSync(file, mtime, mtime);
  };

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'w11m-snoozed-'));
    file = path.join(dir, 'snooze-wakes.json');
    mtime = NOW;
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('берёт больший срок из наборов двух отправителей', () => {
    write({ one: { s1: NOW + 100, s2: NOW + 900 }, two: { s1: NOW + 500, s2: NOW + 300 } });
    expect(snoozedUntil(file, NOW)).toEqual({ s1: NOW + 500, s2: NOW + 900 });
  });

  it('читает срок и числом, и объектом { at, unread }', () => {
    write({ one: { s1: NOW + 100, s2: { at: NOW + 200, unread: true } } });
    expect(snoozedUntil(file, NOW)).toEqual({ s1: NOW + 100, s2: NOW + 200 });
  });

  it('не отдаёт прошедший срок, и когда он прошёл без записи файла', () => {
    write({ one: { gone: NOW - 1, now: NOW, later: NOW + 100 } });
    expect(snoozedUntil(file, NOW)).toEqual({ later: NOW + 100 });
    expect(snoozedUntil(file, NOW + 100)).toEqual({});
  });

  it('пропускает кривые значения', () => {
    write({ one: { a: 'скоро', b: null, c: {}, d: NOW + 100 }, two: null, three: 5 });
    expect(snoozedUntil(file, NOW)).toEqual({ d: NOW + 100 });
  });

  it('нет файла и битый JSON — пусто', () => {
    expect(snoozedUntil(file, NOW)).toEqual({});
    write('{');
    expect(snoozedUntil(file, NOW)).toEqual({});
    write('null');
    expect(snoozedUntil(file, NOW)).toEqual({});
  });

  it('перечитывает файл по новому mtime', () => {
    write({ one: { s1: NOW + 100 } });
    expect(snoozedUntil(file, NOW)).toEqual({ s1: NOW + 100 });
    write({ one: { s2: NOW + 200 } });
    expect(snoozedUntil(file, NOW)).toEqual({ s2: NOW + 200 });
    fs.rmSync(file);
    expect(snoozedUntil(file, NOW)).toEqual({});
  });
});
