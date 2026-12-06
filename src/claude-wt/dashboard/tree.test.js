import { describe, it, expect } from 'vitest';
import { buildTree, dimmedLast } from './tree.js';

const s = (id, headId = null, open = true) => ({ id, headId, open });
const ids = (nodes) => nodes.map((n) => n.session.id);
const all = (nodes) => nodes.flatMap((n) => [n.session.id, ...all(n.children)]);

describe('buildTree', () => {
  it('вкладывает head -> coord -> детей', () => {
    const roots = buildTree([s('h'), s('c', 'h'), s('k1', 'c'), s('k2', 'c')]);
    expect(ids(roots)).toEqual(['h']);
    expect(ids(roots[0].children)).toEqual(['c']);
    expect(ids(roots[0].children[0].children)).toEqual(['k1', 'k2']);
  });

  it('глубина 3', () => {
    const roots = buildTree([s('h'), s('c', 'h'), s('k', 'c')]);
    expect(roots[0].children[0].children[0].session.id).toBe('k');
    expect(roots[0].children[0].children[0].children).toEqual([]);
  });

  it('ребёнок закрытого или отсутствующего родителя — корень', () => {
    const roots = buildTree([s('h', null, false), s('c', 'h'), s('x', 'nobody')]);
    expect(ids(roots)).toEqual(['c', 'x']);
  });

  it('закрытые сессии в дерево не попадают', () => {
    const roots = buildTree([s('h'), s('c', 'h', false), s('k', 'c')]);
    expect(all(roots)).toEqual(['h', 'k']);
    expect(ids(roots)).toEqual(['h', 'k']);
  });

  it('порядок корней и детей — порядок входного списка', () => {
    const roots = buildTree([s('k2', 'h'), s('b'), s('h'), s('k1', 'h')]);
    expect(ids(roots)).toEqual(['b', 'h']);
    expect(ids(roots[1].children)).toEqual(['k2', 'k1']);
  });

  it('петля a <-> b и сам себе родитель — каждая сессия ровно один раз', () => {
    const roots = buildTree([s('a', 'b'), s('b', 'a'), s('self', 'self'), s('k', 'a')]);
    expect(all(roots).sort()).toEqual(['a', 'b', 'k', 'self']);
    expect(ids(roots)).toContain('self');
  });

  it('петля длиннее двух и ветка из неё', () => {
    const roots = buildTree([s('a', 'c'), s('b', 'a'), s('c', 'b'), s('x', 'b')]);
    expect(all(roots).sort()).toEqual(['a', 'b', 'c', 'x']);
  });

  it('пустой список и мусор — пустое дерево', () => {
    expect(buildTree([])).toEqual([]);
    expect(buildTree(undefined)).toEqual([]);
  });
});

describe('dimmedLast — погашенное в конец (решение Стаса 06.12)', () => {
  const n = (id, children = []) => ({ session: { id }, children });
  const ids = (nodes) => nodes.map((x) => x.session.id);
  const dimOf = (...dimmedIds) => (s) => dimmedIds.includes(s.id);

  it('корни: погашенные после остальных, порядок внутри групп прежний', () => {
    const roots = [n('d1'), n('a'), n('d2'), n('b'), n('d3'), n('c')];
    expect(ids(dimmedLast(roots, dimOf('d1', 'd2', 'd3')))).toEqual(['a', 'b', 'c', 'd1', 'd2', 'd3']);
  });

  it('ничего не погашено или всё — порядок не меняется', () => {
    const roots = [n('a'), n('b'), n('c')];
    expect(ids(dimmedLast(roots, dimOf()))).toEqual(['a', 'b', 'c']);
    expect(ids(dimmedLast(roots, dimOf('a', 'b', 'c')))).toEqual(['a', 'b', 'c']);
  });

  it('дети одного родителя сортируются на своём уровне', () => {
    const [h] = dimmedLast([n('h', [n('k1'), n('k2'), n('k3')])], dimOf('k1'));
    expect(ids(h.children)).toEqual(['k2', 'k3', 'k1']);
  });

  it('погашенный head с ярким ребёнком остаётся на месте', () => {
    const roots = [n('h', [n('kid')]), n('a')];
    expect(ids(dimmedLast(roots, dimOf('h')))).toEqual(['h', 'a']);
  });

  it('погашенный head с ярким внуком остаётся на месте', () => {
    const roots = [n('h', [n('co', [n('grand')])]), n('a')];
    const out = dimmedLast(roots, dimOf('h', 'co'));
    expect(ids(out)).toEqual(['h', 'a']);
    expect(ids(out[0].children)).toEqual(['co']);
  });

  it('head уходит в конец, только если погашено всё поддерево', () => {
    const roots = [n('h', [n('co', [n('grand')])]), n('a')];
    expect(ids(dimmedLast(roots, dimOf('h', 'co', 'grand')))).toEqual(['a', 'h']);
  });

  it('яркий head с погашенными детьми на месте, дети внутри — по правилу', () => {
    const roots = [n('h', [n('k1'), n('k2')]), n('a')];
    const out = dimmedLast(roots, dimOf('k1'));
    expect(ids(out)).toEqual(['h', 'a']);
    expect(ids(out[0].children)).toEqual(['k2', 'k1']);
  });

  it('входное дерево не меняется', () => {
    const roots = [n('d', [n('x'), n('y')]), n('a')];
    dimmedLast(roots, dimOf('d', 'x'));
    expect(ids(roots)).toEqual(['d', 'a']);
    expect(ids(roots[0].children)).toEqual(['x', 'y']);
  });
});
