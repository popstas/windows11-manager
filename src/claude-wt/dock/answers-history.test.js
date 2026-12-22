import { describe, it, expect } from 'vitest';
import { historyOf, ANSWERED, NEWER } from './answers-history.js';

const ask = (id, at) => ({ id, at, kind: 'questions', questions: [{ n: 1, options: { a: 'Да', b: 'Нет' } }] });
const marked = (id, at, text = `итог ${id}`) => ({ id, at, kind: 'marked', text });
const live = (over = {}) => ({ kind: 'review', askKind: 'review', state: 'review', choicesId: null, text: 'хвост', at: 500, blocked: null, ...over });
const view = (items, over = {}) => historyOf(items, { live: live(), humanAt: 100, ...over });

describe('historyOf', () => {
  it('нет пунктов — history: null и live', () => {
    expect(view([])).toEqual({ entry: 'live', item: null, history: null, readOnly: false, reason: null, closed: false });
  });

  it('открытый итог и живой review с другим текстом — по умолчанию пункт', () => {
    const items = [marked('m1', 200)];
    expect(view(items)).toMatchObject({
      entry: 'm1', item: items[0], readOnly: false,
      history: { index: 1, total: 2, prev: null, next: 'live', at: 200, kind: 'marked', id: 'm1' },
    });
  });

  it('живой review с тем же текстом — пункт и есть live, лишнего в total нет', () => {
    const items = [ask('q1', 150), marked('m1', 200, 'хвост\n')];
    expect(view(items)).toMatchObject({
      entry: 'live', item: null, history: { index: 2, total: 2, prev: 'q1', next: null, at: 200, kind: 'marked', id: 'm1' },
    });
    // Запрос по id такого пункта — тоже live: черновик пикера не теряет адрес.
    expect(view(items, { entry: 'm1' }).entry).toBe('live');
  });

  it('обрезанные хуком тексты сравниваются по общему началу', () => {
    const items = [marked('m1', 200, `${'я'.repeat(50)}…`)];
    expect(view(items, { live: live({ text: `${'я'.repeat(48)}…` }) }).history.total).toBe(1);
  });

  it('живые choices — всегда live; тот же choices.id не считается дважды', () => {
    const items = [ask('q1', 200)];
    const res = view(items, { live: live({ kind: 'choices', askKind: 'choices', choicesId: 'q1' }) });
    expect(res).toMatchObject({ entry: 'live', history: { total: 1, id: 'q1', kind: 'questions' } });
  });

  it.each([
    ['диалог', { kind: 'dialog', askKind: 'dialog', state: 'question' }],
    ['неподдержанный диалог', { kind: 'none', askKind: 'dialog', state: 'question' }],
    ['работает', { kind: 'none', askKind: undefined, state: 'active' }],
  ])('%s — по умолчанию live без своего пункта', (_name, over) => {
    const res = view([marked('m1', 200)], { live: live(over) });
    expect(res).toMatchObject({ entry: 'live', history: { index: 2, total: 2, prev: 'm1', next: null, id: null, kind: null, at: 500 } });
  });

  it('отвеченный пункт: по умолчанию live, по entry — только чтение', () => {
    const items = [ask('q1', 90)];
    expect(view(items).entry).toBe('live');
    expect(view(items, { entry: 'q1' })).toMatchObject({ entry: 'q1', readOnly: true, reason: ANSWERED, closed: true });
  });

  it('два открытых с вопросами — старый только чтение', () => {
    const items = [ask('q1', 150), ask('q2', 200)];
    expect(view(items, { entry: 'q1' })).toMatchObject({ readOnly: true, reason: NEWER, closed: false });
    expect(view(items, { entry: 'q2' }).readOnly).toBe(false);
  });

  it('живые вопросы, которых нет в истории, новее любых пунктов', () => {
    const res = view([ask('q1', 150)], { entry: 'q1', live: live({ kind: 'choices', choicesId: 'fresh' }) });
    expect(res).toMatchObject({ readOnly: true, reason: NEWER });
  });

  it('итог под новыми вопросами остаётся доступен для ответа', () => {
    expect(view([marked('m1', 150), ask('q1', 200)], { entry: 'm1' }).readOnly).toBe(false);
  });

  it('причина окна или состояния — только чтение', () => {
    const res = view([marked('m1', 200)], { live: live({ blocked: 'окна нет' }) });
    expect(res).toMatchObject({ entry: 'm1', readOnly: true, reason: 'окна нет' });
  });

  it('края и неизвестный entry', () => {
    const items = [marked('a', 110), marked('b', 120)];
    expect(view(items, { entry: 'a' }).history).toMatchObject({ index: 1, total: 3, prev: null, next: 'b' });
    expect(view(items, { entry: 'live' }).history).toMatchObject({ index: 3, prev: 'b', next: null });
    expect(view(items, { entry: 'вытеснен' }).entry).toBe('b');
  });
});
