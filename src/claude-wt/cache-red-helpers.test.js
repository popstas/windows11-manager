import { describe, it, expect } from 'vitest';
import { cacheRed, ownCache, cacheRedMinOf } from './cache-red-helpers.js';
import { mergeClaudeWtConfig } from './daemon-helpers.js';

const AT = 1_800_000_000;
// Кеш остывает в AT + 3600 - 5, красная — последние 900 секунд до этого.
const END = AT + 3595;
const FROM = END - 900;
const sess = (over = {}) => ({ cacheAt: AT, cacheOwn: { agentState: 'review', agentUpdated: AT }, ...over });

describe('cacheRed', () => {
  it('красная ровно в окне [end - 900, end)', () => {
    expect(cacheRed(sess(), 'idle', FROM - 1)).toBe(false);
    expect(cacheRed(sess(), 'idle', FROM)).toBe(true);
    expect(cacheRed(sess(), 'idle', END - 1)).toBe(true);
    expect(cacheRed(sess(), 'idle', END)).toBe(false);
  });

  it('question, review и idle красятся, active, closed и empty — нет', () => {
    for (const status of ['question', 'review', 'idle']) expect(cacheRed(sess(), status, FROM), status).toBe(true);
    for (const status of ['active', 'closed', 'empty']) expect(cacheRed(sess(), status, FROM), status).toBe(false);
  });

  it('новый ход после метки гасит красный', () => {
    const active = sess({ cacheOwn: { agentState: 'active', agentUpdated: AT + 100 } });
    expect(cacheRed(active, 'idle', FROM)).toBe(false);
    const reviewed = sess({ cacheOwn: { agentState: 'review', agentUpdated: AT + 100 } });
    expect(cacheRed(reviewed, 'review', FROM)).toBe(false);
    // idle-уведомление двигает updated без вызова API — не новый ход.
    const waited = sess({ cacheOwn: { agentState: 'idle', agentUpdated: AT + 100 } });
    expect(cacheRed(waited, 'idle', FROM)).toBe(true);
  });

  it('без cacheAt не красная', () => {
    expect(cacheRed({}, 'idle', FROM)).toBe(false);
    expect(cacheRed(null, 'idle', FROM)).toBe(false);
  });

  it('сессия из autoExtendIds не красная, остальные краснеют', () => {
    const autoExtendIds = new Set(['s1']);
    expect(cacheRed(sess({ id: 's1' }), 'idle', FROM, 15, autoExtendIds)).toBe(false);
    expect(cacheRed(sess({ id: 's2' }), 'idle', FROM, 15, autoExtendIds)).toBe(true);
    expect(cacheRed(sess({ id: 's1' }), 'question', FROM, 15, autoExtendIds)).toBe(false);
    expect(cacheRed(sess({ id: 's1' }), 'idle', FROM, 15, undefined)).toBe(true);
  });
});

describe('ownCache', () => {
  const rec = (state, updated = AT) => ({ state, updated });

  it('метка и состояние своей записи; без записи хука — пустое состояние', () => {
    expect(ownCache('a', AT, rec('review'), new Map())).toEqual({ cacheAt: AT, cacheOwn: { agentState: 'review', agentUpdated: AT } });
    expect(ownCache('a', AT, null, new Map())).toEqual({ cacheAt: AT, cacheOwn: { agentState: null, agentUpdated: 0 } });
  });

  it('метки нет — нет и полей', () => {
    expect(ownCache('a', 0, rec('review'), new Map())).toEqual({});
    expect(ownCache('a', undefined, rec('review'), new Map())).toEqual({});
  });

  it('active в пределах запаса метку не отживает: ход кончился — карточка краснеет', () => {
    const spent = new Map();
    ownCache('a', AT, rec('active', AT + 1), spent);
    const done = ownCache('a', AT, rec('review', AT + 2), spent);
    expect(done.cacheAt).toBe(AT);
    expect(cacheRed(done, 'review', AT + 3000)).toBe(true);
  });

  it('прерванный ход: active в пределах запаса, потом settle в idle — красная', () => {
    const spent = new Map();
    const working = ownCache('a', AT, rec('active', AT + 30), spent);
    expect(cacheRed(working, 'active', AT + 3000)).toBe(false);
    const settled = ownCache('a', AT, rec('idle', AT + 30), spent);
    expect(cacheRed(settled, 'idle', AT + 3000)).toBe(true);
  });

  it('увиденный новый ход помнится, пока дамп не принесёт другую метку', () => {
    const spent = new Map();
    expect(ownCache('a', AT, rec('active', AT + 100), spent)).toEqual({});
    // Ход кончился, idle-уведомление: по записи новый ход уже не виден.
    expect(ownCache('a', AT, rec('idle', AT + 100), spent)).toEqual({});
    expect(ownCache('a', AT + 500, rec('idle', AT + 500), spent).cacheAt).toBe(AT + 500);
    // Память своя у каждой сессии.
    expect(ownCache('b', AT, rec('idle', AT + 100), spent).cacheAt).toBe(AT);
  });
});

describe('порог claudeWt.cacheRedMin', () => {
  it('умолчание 15 и у пустого, и у кривого значения', () => {
    for (const bad of [undefined, null, '', '  ', 'abc', -1, NaN, Infinity, true, [], {}, 60, 1000]) {
      expect(cacheRedMinOf(bad), JSON.stringify(bad) ?? String(bad)).toBe(15);
    }
  });

  it('0…59 берётся как есть, строка из YAML тоже', () => {
    for (const [raw, min] of [[0, 0], [25, 25], ['25', 25], [59, 59]]) expect(cacheRedMinOf(raw)).toBe(min);
  });

  it('конфиг claudeWt несёт уже проверенное значение', () => {
    expect(mergeClaudeWtConfig({}).cacheRedMin).toBe(15);
    expect(mergeClaudeWtConfig({ cacheRedMin: 25 }).cacheRedMin).toBe(25);
    expect(mergeClaudeWtConfig({ cacheRedMin: -5 }).cacheRedMin).toBe(15);
    expect(mergeClaudeWtConfig({ cacheRedMin: 0 }).cacheRedMin).toBe(0);
  });

  it('окно по порогу: 25 минут — шире, 0 — красного нет', () => {
    const from = END - 1500;
    expect(cacheRed(sess(), 'idle', from - 1, 25)).toBe(false);
    expect(cacheRed(sess(), 'idle', from, 25)).toBe(true);
    expect(cacheRed(sess(), 'idle', END, 25)).toBe(false);
    for (const now of [FROM, END - 1]) expect(cacheRed(sess(), 'idle', now, 0)).toBe(false);
  });
});
