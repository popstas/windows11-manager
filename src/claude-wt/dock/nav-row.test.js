// src/claude-wt/dock/nav-row.test.js
import { describe, it, expect } from 'vitest';
import { navRow, rootOf, descendantsOf } from './nav-row.js';

const s = (id, over = {}) => ({ id, title: id, open: true, lastActivity: 0, ...over });
const ids = (row) => row.map((x) => x.id);

// head ─┬─ co-x ─┬─ ex1
//       │        └─ ex2 ── grand
//       └─ side
const PARENTS = { 'co-x': 'head', ex1: 'co-x', ex2: 'co-x', grand: 'ex2', side: 'head' };
const SESSIONS = ['head', 'co-x', 'ex1', 'ex2', 'grand', 'side', 'solo'].map((id) => s(id));

describe('navRow', () => {
  it('меню на head — его потомки на любой глубине, coord первым, сам head не входит', () => {
    const row = navRow({ sessions: SESSIONS, focusId: 'head', parents: PARENTS, limit: 9, sort: 'name' });
    expect(ids(row)).toEqual(['co-x', 'ex1', 'ex2', 'grand', 'side']);
  });

  it('меню на ребёнке любой глубины — вся группа корня: корень первым, coord, остальные; S на своём месте', () => {
    for (const focusId of ['co-x', 'ex1', 'grand', 'side']) {
      const row = navRow({ sessions: SESSIONS, focusId, parents: PARENTS, limit: 9, sort: 'name' });
      expect(ids(row), focusId).toEqual(['head', 'co-x', 'ex1', 'ex2', 'grand', 'side']);
    }
  });

  it('остальные потомки — в порядке слотов (sort), coord — тоже по нему между собой', () => {
    const sessions = [
      s('head'), s('co-b', { lastActivity: 1 }), s('co-a', { lastActivity: 5 }),
      s('k1', { lastActivity: 10 }), s('k2', { lastActivity: 30 }), s('k3', { lastActivity: 20 }),
    ];
    const parents = { 'co-a': 'head', 'co-b': 'head', k1: 'co-a', k2: 'head', k3: 'co-b' };
    const row = navRow({ sessions, focusId: 'head', parents, limit: 9, sort: 'recent' });
    expect(ids(row)).toEqual(['co-a', 'co-b', 'k2', 'k3', 'k1']);
  });

  it('только сессии с открытым окном; корень без окна — ряд без него', () => {
    const sessions = SESSIONS.map((x) => (['head', 'ex2'].includes(x.id) ? { ...x, open: false } : x));
    const row = navRow({ sessions, focusId: 'ex1', parents: PARENTS, limit: 9, sort: 'name' });
    // Закрытый ex2 из ряда ушёл, а его ребёнок grand с окном остался.
    expect(ids(row)).toEqual(['co-x', 'ex1', 'grand', 'side']);
  });

  it('сессия без родителя и потомков — ряда нет', () => {
    expect(navRow({ sessions: SESSIONS, focusId: 'solo', parents: PARENTS, limit: 9 })).toEqual([]);
  });

  it('все из группы без окна — ряда нет', () => {
    const sessions = SESSIONS.map((x) => (x.id === 'solo' ? x : { ...x, open: false }));
    expect(navRow({ sessions, focusId: 'head', parents: PARENTS, limit: 9 })).toEqual([]);
  });

  it('меню без сессии или без клавиш — ряда нет', () => {
    expect(navRow({ sessions: SESSIONS, focusId: null, parents: PARENTS, limit: 9 })).toEqual([]);
    expect(navRow({ sessions: SESSIONS, focusId: 'head', parents: PARENTS, limit: 0 })).toEqual([]);
  });

  it('не больше limit клавиш, корень и coord не вытесняются', () => {
    const row = navRow({ sessions: SESSIONS, focusId: 'ex1', parents: PARENTS, limit: 3, sort: 'name' });
    expect(ids(row)).toEqual(['head', 'co-x', 'ex1']);
    const root = navRow({ sessions: SESSIONS, focusId: 'head', parents: PARENTS, limit: 2, sort: 'name' });
    expect(ids(root)).toEqual(['co-x', 'ex1']);
  });

  it('S не влезла — вытесняет последнюю клавишу и встаёт на её место', () => {
    const row = navRow({ sessions: SESSIONS, focusId: 'grand', parents: PARENTS, limit: 3, sort: 'name' });
    expect(ids(row)).toEqual(['head', 'co-x', 'grand']);
    const side = navRow({ sessions: SESSIONS, focusId: 'side', parents: PARENTS, limit: 4, sort: 'name' });
    expect(ids(side)).toEqual(['head', 'co-x', 'ex1', 'side']);
  });

  it('S влезла — ничего не вытесняется', () => {
    const row = navRow({ sessions: SESSIONS, focusId: 'co-x', parents: PARENTS, limit: 3, sort: 'name' });
    expect(ids(row)).toEqual(['head', 'co-x', 'ex1']);
  });

  it('в ряду одна S (корень закрыт, остальные без окна) — ряда нет', () => {
    const sessions = SESSIONS.map((x) => (x.id === 'ex1' ? x : { ...x, open: false }));
    expect(navRow({ sessions, focusId: 'ex1', parents: PARENTS, limit: 9 })).toEqual([]);
    // Одна клавиша на ряд — та же одна S, ряда нет.
    expect(navRow({ sessions: SESSIONS, focusId: 'ex1', parents: PARENTS, limit: 1 })).toEqual([]);
  });

  it('S без окна в ряд не возвращается', () => {
    const sessions = SESSIONS.map((x) => (x.id === 'grand' ? { ...x, open: false } : x));
    const row = navRow({ sessions, focusId: 'grand', parents: PARENTS, limit: 3, sort: 'name' });
    expect(ids(row)).toEqual(['head', 'co-x', 'ex1']);
  });

  it('цикл в родстве не зацикливает обход и не дублирует сессии', () => {
    const parents = { a: 'b', b: 'a', c: 'a' };
    const sessions = [s('a'), s('b'), s('c')];
    expect(rootOf('a', parents)).toBe('b');
    expect([...descendantsOf('b', parents)].sort()).toEqual(['a', 'c']);
    const row = navRow({ sessions, focusId: 'a', parents, limit: 9, sort: 'name' });
    expect(ids(row)).toEqual(['b', 'a', 'c']);
  });

  it('сессии вне группы S в ряд не попадают', () => {
    const parents = { ...PARENTS, other: 'otherHead' };
    const sessions = [...SESSIONS, s('otherHead'), s('other')];
    const row = navRow({ sessions, focusId: 'head', parents, limit: 9, sort: 'name' });
    expect(ids(row)).not.toContain('other');
    expect(ids(row)).not.toContain('otherHead');
  });

  it('coord узнаётся по подписи (label), если она есть', () => {
    const sessions = [s('head'), s('x1', { label: 'co-run' }), s('a1')];
    const row = navRow({ sessions, focusId: 'head', parents: { x1: 'head', a1: 'head' }, limit: 9, sort: 'name' });
    expect(ids(row)).toEqual(['x1', 'a1']);
  });
});
