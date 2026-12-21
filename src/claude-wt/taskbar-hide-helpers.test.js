import { describe, it, expect } from 'vitest';
import { parseHideSet, hasSignal, nextExplicit, wantedHidden, planTabs } from './taskbar-hide-helpers.js';

const U = '11111111-1111-4111-8111-111111111111';
const V = '22222222-2222-4222-8222-222222222222';

describe('parseHideSet', () => {
  it('оставляет только UUID', () => {
    expect(parseHideSet({ sessions: [U, 'x', 5, '__proto__'] })).toEqual(new Set([U]));
  });
  it('не объект — пустой набор', () => {
    expect(parseHideSet(null).size).toBe(0);
    expect(parseHideSet({ sessions: 'x' }).size).toBe(0);
  });
  it('строка JSON разбирается: так тело приходит по MQTT', () => {
    expect(parseHideSet(JSON.stringify({ sessions: [U, 'x', V] }))).toEqual(new Set([U, V]));
  });
  it('кривой JSON и пустая строка — пустой набор', () => {
    expect(parseHideSet('{sessions:').size).toBe(0);
    expect(parseHideSet('').size).toBe(0);
    expect(parseHideSet('"x"').size).toBe(0);
  });
});

describe('hasSignal', () => {
  it('вопрос и непросмотренный итог — сигнал', () => {
    expect(hasSignal({ agentState: 'question', agentSeen: true })).toBe(true);
    expect(hasSignal({ agentState: 'review', agentSeen: false })).toBe(true);
  });
  it('тихий review — не сигнал, кроме непросмотренного нетихого хода и unread', () => {
    expect(hasSignal({ agentState: 'review', agentSeen: false, agentQuiet: true })).toBe(false);
    expect(hasSignal({ agentState: 'review', agentSeen: false, agentQuiet: true, agentLoudUnseen: true })).toBe(true);
    expect(hasSignal({ agentState: 'review', agentSeen: false, agentQuiet: true, agentUnread: true })).toBe(true);
    expect(hasSignal({ agentState: 'question', agentSeen: false, agentQuiet: true })).toBe(true);
    expect(hasSignal(undefined)).toBe(false);
    expect(hasSignal(null)).toBe(false);
  });
  it('просмотренный итог, idle, active, null — не сигнал', () => {
    expect(hasSignal({ agentState: 'review', agentSeen: true })).toBe(false);
    expect(hasSignal({ agentState: 'idle', agentSeen: false })).toBe(false);
    expect(hasSignal({ agentState: 'active', agentSeen: false })).toBe(false);
    expect(hasSignal({ agentState: null, agentSeen: false })).toBe(false);
  });
});

describe('nextExplicit', () => {
  it('hide на active без sawIdle — тот же', () => {
    const e = { mode: 'hide' };
    expect(nextExplicit(e, 'active')).toBe(e);
  });
  it('hide на review — sawIdle', () => {
    expect(nextExplicit({ mode: 'hide' }, 'review')).toEqual({ mode: 'hide', sawIdle: true });
  });
  it('hide с sawIdle на active — снимается', () => {
    expect(nextExplicit({ mode: 'hide', sawIdle: true }, 'active')).toBeNull();
  });
  it('show не меняется', () => {
    const e = { mode: 'show' };
    expect(nextExplicit(e, 'active')).toBe(e);
  });
});

describe('wantedHidden', () => {
  const sessions = [{ id: 10, sessionId: U }, { id: 20, sessionId: V }];
  const run = ({ set = [], explicit = {}, signal = [] }) => wantedHidden({
    sessions, set: new Set(set),
    explicitOf: s => explicit[s], signalOf: s => signal.includes(s),
  });
  it('в наборе — спрятано', () => expect(run({ set: [U] })).toEqual(new Set([10])));
  it('в наборе с сигналом — нет', () => expect(run({ set: [U], signal: [U] }).size).toBe(0));
  it('явная hide вне набора — спрятано', () => {
    expect(run({ explicit: { [V]: { mode: 'hide' } } })).toEqual(new Set([20]));
  });
  it('явная hide с сигналом — нет', () => {
    expect(run({ explicit: { [V]: { mode: 'hide' } }, signal: [V] }).size).toBe(0);
  });
  it('явная show в наборе — нет', () => {
    expect(run({ set: [U], explicit: { [U]: { mode: 'show' } } }).size).toBe(0);
  });
});

describe('planTabs', () => {
  it('закрытое окно не попадает никуда', () => {
    const r = planTabs(new Set([1]), new Set([2]), new Set([]), false);
    expect(r).toEqual({ remove: [], add: [] });
  });
  it('новое прячется, ушедшее возвращается, отсортировано', () => {
    const r = planTabs(new Set([5, 1]), new Set([9, 3, 1]), new Set([1, 3, 5, 9]), false);
    expect(r).toEqual({ remove: [3, 9], add: [5] });
  });
  it('reapply повторяет уже спрятанные', () => {
    const r = planTabs(new Set([1]), new Set([1, 2]), new Set([1, 2]), true);
    expect(r).toEqual({ remove: [1, 2], add: [] });
  });
});

describe('background', () => {
  it('background не снимается новым ходом', () => {
    const e = { mode: 'background', sawIdle: true };
    expect(nextExplicit(e, 'active')).toEqual(e);
  });
  it('background: сигнал - вопрос, ошибка API, свой непросмотренный итог', () => {
    const own = { background: true };
    const kid = { background: true, child: true };
    const final = { agentState: 'review', agentSeen: false };
    expect(hasSignal({ agentState: 'question' }, kid)).toBe(true);
    expect(hasSignal({ agentState: 'idle', agentApiError: true }, kid)).toBe(true);
    expect(hasSignal(final, own)).toBe(true);
    expect(hasSignal(final, kid)).toBe(false);
    expect(hasSignal({ agentState: 'idle', agentApiError: true })).toBe(false); // обычная сессия - как раньше
  });
  it('background: idle с непросмотренным итогом и открытый вопрос — сигнал', () => {
    // Хук через минуту простоя переводит review в idle, а фоновый субагент — question в active.
    const unseen = { agentState: 'idle', agentSeen: false, agentLoudUnseen: true };
    expect(hasSignal(unseen, { background: true })).toBe(true);
    expect(hasSignal(unseen, { background: true, child: true })).toBe(false);
    expect(hasSignal(unseen)).toBe(false);
    expect(hasSignal({ agentState: 'idle', agentLoudUnseen: false }, { background: true })).toBe(false); // свежая
    const asked = { agentState: 'active', agentQuestionOpen: true };
    expect(hasSignal(asked, { background: true, child: true })).toBe(true);
    expect(hasSignal(asked)).toBe(false);
  });
  it('background прячет кнопку только у свёрнутого окна', () => {
    const base = { sessions: [{ id: 1, sessionId: U }], set: new Set(), explicitOf: () => ({ mode: 'background' }), signalOf: () => false };
    expect(wantedHidden({ ...base, minimizedOf: () => true })).toEqual(new Set([1]));
    expect(wantedHidden({ ...base, minimizedOf: () => false })).toEqual(new Set());
  });
});
