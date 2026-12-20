import { describe, it, expect } from 'vitest';
import { slotText, slotUsage, sessionEntity } from './entities.js';
import { VENDORS } from '../vendors.js';
import { buildSlots } from './session-slots.js';

const NOW = 1_800_000_000;

describe('slotText и вендор', () => {
  it('строка codex и agy начинается с метки после глифа состояния', () => {
    expect(slotText({ status: 'active', title: 'bus-smoke-codex', vendor: 'codex' })).toBe('> cx:bus-smoke-codex');
    expect(slotText({ status: 'review', title: 'ccfzf-codex', vendor: 'codex' })).toBe('! cx:ccfzf-codex');
    expect(slotText({ status: 'closed', title: 'x', vendor: 'codex' })).toBe('x cx:x');
    expect(slotText({ status: 'active', title: 'agy-adopt', vendor: 'agy' })).toBe('> ag:agy-adopt');
    expect(slotText({ status: 'review', title: 'agy-adopt', vendor: 'agy' })).toBe('! ag:agy-adopt');
  });

  it('неизвестный агент — без префикса, claude — без префикса', () => {
    expect(slotText({ status: 'idle', title: 'x', vendor: 'zzz' })).toBe('- x');
    expect(slotText({ status: 'idle', title: 'x', vendor: 'claude' })).toBe('- x');
  });

  it('у Claude текст прежний: и с vendor claude, и без поля', () => {
    for (const vendor of ['claude', undefined, '']) {
      expect(slotText({ status: 'active', title: 'ccfzf', vendor })).toBe('> ccfzf');
      expect(slotText({ status: 'question', title: 'home', vendor })).toBe('? home');
    }
  });

  it('пустой слот и пустой заголовок у codex — всё так же «-»', () => {
    expect(slotText({ status: 'empty', vendor: 'codex' })).toBe('-');
    expect(slotText({ status: 'active', title: '  ', vendor: 'codex' })).toBe('-');
  });

  it('метка — только ASCII: встроенный шрифт openHASP другого не рисует', () => {
    for (const label of Object.values(VENDORS).map((r) => r.haPrefix).filter(Boolean)) expect(label).toMatch(/^[\x20-\x7e]+$/);
  });
});

describe('slotUsage', () => {
  it('токены — `243k`; токенов нет — процент; ничего нет — `-`', () => {
    expect(slotUsage({ status: 'active', contextTokens: 243000, contextPct: 24 })).toBe('243k');
    expect(slotUsage({ status: 'active', contextTokens: 0, contextPct: 47 })).toBe('47%');
    expect(slotUsage({ status: 'active', contextPct: 47 })).toBe('47%');
    expect(slotUsage({ status: 'active', contextTokens: 0, contextPct: 0 })).toBe('-');
    expect(slotUsage({ status: 'empty', contextTokens: 243000 })).toBe('-');
    expect(slotUsage(null)).toBe('-');
  });

  it('атрибут context_tokens рядом с context_pct', () => {
    const [slot] = buildSlots([{ id: 'c', title: 't', cwd: '/p', open: true, agentState: 'active',
      agentContextPct: 24, agentContextTokens: 243000, agentCompactPct: 61 }], 1);
    expect(sessionEntity(slot, NOW).attributes).toMatchObject({ usage: '243k', context_pct: 24, context_tokens: 243000 });
  });
});

describe('sessionEntity: атрибут vendor', () => {
  const claudeSession = {
    id: 'c1', title: 'ccfzf', cwd: '/p', open: true, agentState: 'active', agentTurnAt: NOW - 60,
    agentSummary: 'итог', agentDescription: 'итог', agentContextPct: 40, agentCostUsd: 3, lastActivity: NOW - 5,
  };
  const codexSession = { ...claudeSession, id: 'x1', title: 'bus-smoke-codex', vendor: 'codex' };

  it('claude у строки без поля, codex и agy у своих строк', () => {
    const agySession = { ...claudeSession, id: 'a1', title: 'agy-adopt', vendor: 'agy' };
    const entities = buildSlots([claudeSession, codexSession, agySession], 3).map(s => sessionEntity(s, NOW));
    const claude = entities.find(e => e.attributes.session_id === 'c1');
    const codex = entities.find(e => e.attributes.session_id === 'x1');
    const agy = entities.find(e => e.attributes.session_id === 'a1');
    expect(claude.attributes.vendor).toBe('claude');
    expect(codex.attributes.vendor).toBe('codex');
    expect(codex.attributes.text).toBe('> cx:bus-smoke-codex');
    expect(agy.attributes.vendor).toBe('agy');
    expect(agy.attributes.text).toBe('> ag:agy-adopt');
  });

  it('атрибуты Claude — прежние, плюс один vendor: claude', () => {
    const [slot] = buildSlots([claudeSession], 1);
    const { vendor, ...rest } = sessionEntity(slot, NOW).attributes;
    expect(vendor).toBe('claude');
    expect(rest).toEqual({
      friendly_name: 'Claude session 1', icon: 'mdi:console', slot: 1, session_id: 'c1',
      text: '> ccfzf', title: 'ccfzf', cwd: '/p', status: 'active', open: true, desktop: null, monitor: null,
      last_activity: NOW - 5, message: '', summary: 'итог', last_summary: '', usage: '40%', time: '1m',
      turn_at: NOW - 60, cost_usd: 3, context_pct: 40, context_tokens: 0,
    });
  });
});
