import { describe, it, expect } from 'vitest';
import { buildTree } from './tree.js';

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
