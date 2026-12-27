import { describe, it, expect, beforeEach } from 'vitest';
import { createNotifyCards, MAX_CARDS } from './notify-cards.js';

let time;
let dead;
let unknown;
let cards;
beforeEach(() => {
  time = 1000;
  dead = new Set();
  unknown = new Set();
  cards = createNotifyCards({ now: () => time, isClosed: (id) => (unknown.has(id) ? undefined : dead.has(id)) });
});

const put = (id, type = 'alert', ttlMs = 60_000) => cards.put({ id, who: id, type, text: `text ${id}`, ttlMs });
const shown = () => {
  const c = cards.current();
  return c && [c.card.id, c.card.type, c.more];
};

describe('createNotifyCards', () => {
  it('пусто — null', () => {
    expect(cards.current()).toBeNull();
    expect(cards.count()).toBe(0);
  });

  it('одна карточка на сессию, новая заменяет старую', () => {
    put('a');
    put('a', 'busy');
    expect(shown()).toEqual(['a', 'busy', 0]);
    expect(cards.count()).toBe(1);
  });

  it('alert и busy раньше success, внутри новее выше; more — остальные alert и busy', () => {
    put('a', 'alert');
    put('b', 'success');
    expect(shown()).toEqual(['a', 'alert', 0]);
    put('c', 'busy');
    put('d', 'success');
    expect(shown()).toEqual(['c', 'busy', 1]);
    // Замена поднимает карточку наверх.
    put('a', 'alert');
    expect(shown()).toEqual(['a', 'alert', 1]);
  });

  it('success одной сессии при alert другой не виден; виден, когда alert и busy кончились', () => {
    put('a', 'alert');
    put('b', 'success');
    expect(shown()).toEqual(['a', 'alert', 0]);
    cards.clear('a');
    expect(shown()).toEqual(['b', 'success', 0]);
  });

  it('карточка уходит по сроку', () => {
    put('a', 'alert', 30_000);
    put('b', 'success', 90_000);
    time += 29_999;
    expect(shown()).toEqual(['a', 'alert', 0]);
    time += 1;
    expect(shown()).toEqual(['b', 'success', 0]);
    time += 60_000;
    expect(cards.current()).toBeNull();
  });

  it('карточка уходит с закрытием сессии', () => {
    put('a');
    dead.add('a');
    expect(cards.current()).toBeNull();
    // Ожившая потом сессия карточку не возвращает.
    dead.clear();
    expect(cards.current()).toBeNull();
  });

  it('отставший дамп: сессия числится закрытой уже при появлении карточки — не снимается, пока не была открытой', () => {
    dead.add('a');
    put('a');
    expect(shown()).toEqual(['a', 'alert', 0]);
    dead.delete('a');
    expect(shown()).toEqual(['a', 'alert', 0]);
    dead.add('a');
    expect(cards.current()).toBeNull();
  });

  it('«не знаем» — не подтверждение, что сессия была открыта', () => {
    unknown.add('a');
    put('a');
    unknown.delete('a');
    dead.add('a');
    expect(shown()).toEqual(['a', 'alert', 0]);
  });

  it('dismiss снимает только видимую', () => {
    put('a');
    put('b');
    cards.dismiss();
    expect(shown()).toEqual(['a', 'alert', 0]);
    cards.dismiss();
    cards.dismiss();
    expect(cards.current()).toBeNull();
  });

  it('чужие id не копятся без конца, а замена своей проходит и при полной памяти', () => {
    for (let i = 0; i < MAX_CARDS; i += 1) expect(put(`s${i}`)).toBe(true);
    expect(put('extra')).toBe(false);
    expect(put('s0', 'busy')).toBe(true);
    expect(cards.count()).toBe(MAX_CARDS);
  });
});
