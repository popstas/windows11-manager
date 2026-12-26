import { describe, it, expect } from 'vitest';
import { emptyState, normalizeState, rememberTitle, upsertSlot, pruneSlots } from './state-helpers.js';

describe('rememberTitle', () => {
  it('puts the newest title first', () => {
    expect(rememberTitle(['a', 'b'], 'c')).toEqual(['c', 'a', 'b']);
  });

  it('moves an already known title to the front instead of duplicating it', () => {
    expect(rememberTitle(['a', 'b'], 'b')).toEqual(['b', 'a']);
  });

  it('caps the history at 10 entries', () => {
    const many = Array.from({ length: 12 }, (_, i) => `t${i}`);
    expect(rememberTitle(many, 'new')).toHaveLength(10);
  });

  it('ignores an empty title', () => {
    expect(rememberTitle(['a'], '')).toEqual(['a']);
  });
});

describe('upsertSlot', () => {
  const bounds = { x: 1, y: 2, width: 3, height: 4 };

  it('creates a slot from scratch', () => {
    const slot = upsertSlot(undefined, { title: 'ccfzf', cwd: '/p', bounds, now: 1000 });
    expect(slot).toEqual({ titles: ['ccfzf'], cwd: '/p', bounds, desktop: null, focusedAt: 0, unreadAt: 0, lastSeen: 1000 });
  });

  it('updates bounds without touching the desktop number', () => {
    const before = upsertSlot(undefined, { title: 'ccfzf', bounds, desktop: 2, now: 1000 });
    const after = upsertSlot(before, { bounds: { x: 9, y: 9, width: 3, height: 4 }, now: 2000 });
    expect(after.desktop).toBe(2);
    expect(after.bounds.x).toBe(9);
    expect(after.lastSeen).toBe(2000);
  });

  it('appends a renamed session title to the history', () => {
    const before = upsertSlot(undefined, { title: 'ccfzf', bounds, now: 1000 });
    const after = upsertSlot(before, { title: 'ccfzf CLI', now: 2000 });
    expect(after.titles).toEqual(['ccfzf CLI', 'ccfzf']);
  });
});

describe('normalizeState', () => {
  it('returns an empty state for anything unusable', () => {
    expect(normalizeState(null)).toEqual(emptyState());
    expect(normalizeState({ version: 99 })).toEqual(emptyState());
    expect(normalizeState('nope')).toEqual(emptyState());
  });

  it('отметки без слота переживают JSON; битые и старше 7 дней отброшены', () => {
    const now = 1_800_000_000_000;
    const sec = now / 1000;
    const week = 7 * 24 * 3600;
    const marks = {
      seen: { focusedAt: sec, unreadAt: 0 },
      unread: { focusedAt: sec - 2 * week, unreadAt: sec - week },
      old: { focusedAt: sec - week - 1, unreadAt: 0 },
      half: { focusedAt: sec },
      bad: null,
    };
    const state = normalizeState(JSON.parse(JSON.stringify({ ...emptyState(), marks, lastLayout: ['seen'] })), now);
    expect(state.marks).toEqual({ seen: marks.seen, unread: marks.unread });
    // Отметка — не слот: restore и снимки такую сессию не берут.
    expect(state.slots).toEqual({});
    expect(state.lastLayout).toEqual([]);
  });

  it('файл прежнего вида читается с пустыми отметками', () => {
    expect(normalizeState({ version: 1, slots: {}, lastLayout: [], updated: 3 }).marks).toEqual({});
  });

  it('drops slots without bounds or titles but keeps the rest', () => {
    const state = normalizeState({
      version: 1,
      slots: {
        good: { titles: ['a'], bounds: { x: 0, y: 0, width: 10, height: 10 }, lastSeen: 5 },
        broken: { titles: [], bounds: null },
      },
      lastLayout: ['good', 42],
      updated: 7,
    });
    expect(Object.keys(state.slots)).toEqual(['good']);
    expect(state.lastLayout).toEqual(['good']);
    expect(state.updated).toBe(7);
  });

  // Без переноса отметка «непросмотрено» не пережила бы перезапуск демона, а
  // деплой его перезапускает.
  it('carries unreadAt, zero for files written before the field and for junk', () => {
    const bounds = { x: 0, y: 0, width: 10, height: 10 };
    const state = normalizeState({
      version: 1,
      slots: {
        marked: { titles: ['a'], bounds, unreadAt: 1234 },
        old: { titles: ['b'], bounds },
        junk: { titles: ['c'], bounds, unreadAt: 'вчера' },
      },
    });
    expect(state.slots.marked.unreadAt).toBe(1234);
    expect(state.slots.old.unreadAt).toBe(0);
    expect(state.slots.junk.unreadAt).toBe(0);
  });
});

describe('pruneSlots', () => {
  const DAY = 24 * 3600;
  const NOW = 1_800_000_000;
  const slot = (lastSeen, ...titles) => ({
    titles: titles.length ? titles : ['t'], cwd: '', bounds: { x: 0, y: 0, width: 10, height: 10 },
    desktop: null, focusedAt: 0, unreadAt: 0, lastSeen,
  });
  const state = (slots, lastLayout = []) => ({ ...emptyState(), slots, lastLayout });
  const left = (s, opts = {}) => Object.keys(pruneSlots(s, { nowSec: NOW, ...opts }).slots);

  it('убирает слот, не виденный больше 7 дней, свежий оставляет', () => {
    expect(left(state({ fresh: slot(NOW), old: slot(NOW - 8 * DAY) }))).toEqual(['fresh']);
  });

  it('граница: ровно 7 дней остаётся, на секунду старше — нет', () => {
    expect(left(state({ new: slot(NOW), edge: slot(NOW - 7 * DAY), over: slot(NOW - 7 * DAY - 1) })))
      .toEqual(['new', 'edge']);
  });

  it('возраст — от самого свежего слота, а не от часов: выключенный на месяц ноутбук ничего не теряет', () => {
    const off = NOW - 30 * DAY;
    expect(left(state({ last: slot(off), week: slot(off - 6 * DAY) }))).toEqual(['last', 'week']);
  });

  it('отметка из будущего не уносит остальные: опорная точка не позже часов', () => {
    expect(left(state({ ahead: slot(NOW + 400 * DAY), recent: slot(NOW - DAY) }))).toEqual(['ahead', 'recent']);
  });

  it('слот без lastSeen не трогает: возраст неизвестен', () => {
    expect(left(state({ fresh: slot(NOW), unknown: slot(0) }))).toEqual(['fresh', 'unknown']);
  });

  it('слот из lastLayout остаётся', () => {
    expect(left(state({ fresh: slot(NOW), shown: slot(NOW - 30 * DAY) }, ['shown']))).toEqual(['fresh', 'shown']);
  });

  it('слот открытого окна остаётся по любому из своих заголовков', () => {
    const s = state({ fresh: slot(NOW), mini: slot(NOW - 30 * DAY, 'now', 'before') });
    expect(left(s, { openTitles: ['before'] })).toEqual(['fresh', 'mini']);
  });

  it('слот открытого окна остаётся и когда заголовок знает только дамп', () => {
    const s = state({ fresh: slot(NOW), renamed: slot(NOW - 30 * DAY, 'old-name') });
    expect(left(s, { openTitles: ['new-name'], sessionIndex: { 'new-name': { id: 'renamed' } } }))
      .toEqual(['fresh', 'renamed']);
  });

  it('убирать нечего — тот же объект; остальные поля не тронуты', () => {
    const keep = state({ fresh: slot(NOW) });
    expect(pruneSlots(keep, { nowSec: NOW })).toBe(keep);
    const before = { ...state({ fresh: slot(NOW), old: slot(NOW - 8 * DAY) }, ['fresh']), marks: { m: { focusedAt: 1, unreadAt: 0 } }, updated: 5 };
    const after = pruneSlots(before, { nowSec: NOW });
    expect(after).toEqual({ ...before, slots: { fresh: before.slots.fresh } });
    expect(Object.keys(before.slots)).toEqual(['fresh', 'old']);
  });
});
