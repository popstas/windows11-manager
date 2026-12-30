import { describe, it, expect, vi, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { closedUnread, createClosedAnswers } from './closed-answers.js';
import { startNetReads } from '../net-reads.js';

// Имена и id придуманы.
const NOW = 1_800_000_000;
const item = (id, over = {}) => ({ id, name: `demo-${id}`, at: NOW - 100, closedAt: NOW - 90, ...over });

describe('closedUnread', () => {
  const ids = (items, over) => closedUnread(items, { nowSec: NOW, ...over }).map((i) => i.id);

  it('отдаёт закрытые по at, старые первыми, с closed: true', () => {
    const items = [item('b', { at: NOW - 50 }), item('a', { at: NOW - 500 })];
    expect(closedUnread(items, { nowSec: NOW })).toEqual([
      { id: 'a', name: 'demo-a', at: NOW - 500, closed: true },
      { id: 'b', name: 'demo-b', at: NOW - 50, closed: true },
    ]);
  });

  it('открытая снова, прочитанная, виденная в окне, ребёнок и старше 7 дней не входят', () => {
    const items = [
      item('open'), item('seen'), item('focused'), item('child'), item('old', { closedAt: NOW - 8 * 86400 }),
      item('kept', { closedAt: NOW - 6 * 86400 }),
    ];
    const rows = [{ id: 'open', open: true, focusedAt: 0 }, { id: 'focused', open: false, focusedAt: NOW - 100 }];
    expect(ids(items, { rows, seen: { seen: NOW - 100 }, children: new Set(['child']) })).toEqual(['kept']);
  });

  it('окно выходило вперёд до итога и прочитан прошлый итог — снова непрочитана', () => {
    const rows = [{ id: 'a', open: false, focusedAt: NOW - 101 }];
    expect(ids([item('a')], { rows, seen: { a: NOW - 101 } })).toEqual(['a']);
  });

  it('отложенные в snoozed не входят в очередь', () => {
    const items = [item('a'), item('b')];
    expect(ids(items, { snoozed: new Set(['a']) })).toEqual(['b']);
  });
});

describe('createClosedAnswers', () => {
  let dir;
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  function world({ items, raw, childIds, snoozedIds } = {}) {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'closed-answers-'));
    const progressDir = path.join(dir, 'progress');
    fs.mkdirSync(progressDir);
    const list = path.join(progressDir, 'self-closed.json');
    const seenFile = path.join(dir, 'local', 'closed-seen.json');
    const write = (next) => fs.writeFileSync(list, JSON.stringify({ items: next }));
    if (items) write(items);
    if (raw !== undefined) fs.writeFileSync(list, raw);
    const winMan = { getClaudeWtConfig: () => ({ progressDir, statePath: path.join(dir, 'local', 'state.json') }) };
    const make = () => createClosedAnswers({ winMan, childIds, snoozedIds, now: () => NOW * 1000 });
    return { closed: make(), make, write, list, seenFile, readSeen: () => JSON.parse(fs.readFileSync(seenFile, 'utf8')) };
  }

  it('нет файла, кривой JSON или не тот вид — пусто, а не исключение', () => {
    for (const raw of [undefined, '{oops', '[]', '{"items":{}}', '{"items":[null,{"id":1}]}']) {
      const { closed } = world({ raw });
      expect(closed.unread([])).toEqual([]);
      expect(closed.find('a')).toBeNull();
      expect(closed.markSeen('a')).toBe(false);
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('markSeen убирает сессию без слота, отметка переживает перезапуск', () => {
    const { closed, make, readSeen } = world({ items: [item('a'), item('b')] });
    expect(closed.markSeen('a')).toBe(true);
    expect(readSeen()).toEqual({ a: NOW - 100 });
    expect(make().unread([]).map((i) => i.id)).toEqual(['b']);
    expect(closed.find('a')).toEqual(item('a'));
    expect(closed.markSeen('nope')).toBe(false);
  });

  it('повторное самозакрытие после прочтения снова непрочитано', () => {
    const { closed, write } = world({ items: [item('a')] });
    closed.markSeen('a');
    write([item('a', { at: NOW - 10, closedAt: NOW - 5 })]);
    expect(closed.unread([]).map((i) => i.id)).toEqual(['a']);
  });

  it('отметки старше 7 дней выбрасываются, отметки записей из списка — нет', () => {
    const old = NOW - 8 * 86400;
    const { closed, seenFile, readSeen } = world({ items: [item('a'), item('listed', { at: old })] });
    fs.mkdirSync(path.dirname(seenFile), { recursive: true });
    fs.writeFileSync(seenFile, JSON.stringify({ gone: old, listed: old }));
    closed.markSeen('a');
    expect(readSeen()).toEqual({ listed: old, a: NOW - 100 });
  });

  // `GET /waiting` раз в 5 с: синхронно сетевой диск читается только впервые.
  it('в службе список читает фон: повторный вызов — из памяти', () => {
    const { closed, list } = world({ items: [item('a')] });
    const net = startNetReads({ log: () => {}, setIntervalFn: () => null, clearIntervalFn: () => {} });
    const read = vi.spyOn(fs, 'readFileSync');
    try {
      closed.unread([]);
      closed.unread([]);
      expect(closed.find('a')).not.toBeNull();
      expect(read.mock.calls.filter(([file]) => file === list)).toHaveLength(1);
    } finally {
      read.mockRestore();
      net.stop();
    }
  });

  it('дети из childIds не в очереди', () => {
    const { closed } = world({ items: [item('a'), item('b')], childIds: () => new Set(['a']) });
    expect(closed.unread([]).map((i) => i.id)).toEqual(['b']);
  });

  it('snoozedIds прячет из unread, но isUnread игнорирует snoozed и отсекает прочитанные/открытые/старые/чужие', () => {
    let snoozed = new Set(['a']);
    const { closed } = world({
      items: [
        item('a'),
        item('b'),
        item('seen'),
        item('child'),
        item('old', { closedAt: NOW - 8 * 86400 }),
        item('reopened'),
        item('focused'),
      ],
      childIds: () => new Set(['child']),
      snoozedIds: () => snoozed,
    });
    closed.markSeen('seen');
    const rows = [
      { id: 'reopened', open: true, focusedAt: 0 },
      { id: 'focused', open: false, focusedAt: NOW - 100 },
      { id: 'a', open: false, vendor: 'codex', focusedAt: 0 },
    ];
    expect(closed.unread(rows).map((i) => i.id)).toEqual(['b']);
    expect(closed.isUnread('a', rows)).toBe(true);
    expect(closed.isUnread('b', rows)).toBe(true);
    expect(closed.isUnread('seen', rows)).toBe(false);
    expect(closed.isUnread('child', rows)).toBe(false);
    expect(closed.isUnread('old', rows)).toBe(false);
    expect(closed.isUnread('reopened', rows)).toBe(false);
    expect(closed.isUnread('focused', rows)).toBe(false);
    expect(closed.isUnread('history-only', rows)).toBe(false);
    // После снятия snooze снова в unread.
    snoozed = new Set();
    expect(closed.unread(rows).map((i) => i.id)).toEqual(['a', 'b']);
  });
});
