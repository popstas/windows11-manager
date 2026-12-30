import { describe, it, expect } from 'vitest';

import {
  RECORD_KEYS, VENDORS, UNKNOWN, vendorOf, guardTurnIdOf, openNewVendors, newRoute, newCommandName,
} from './vendors.js';

const filled = () => [...Object.values(VENDORS), UNKNOWN, vendorOf('zzz')];

describe('таблица агентов', () => {
  it('у каждой записи есть каждое поле, пропусков нет', () => {
    expect(RECORD_KEYS).toContain('landedOpaque');
    expect(RECORD_KEYS).toContain('resumableAnswer');
    expect(RECORD_KEYS).toContain('compactFirst');
    for (const rec of filled()) {
      expect(Object.keys(rec).sort()).toEqual([...RECORD_KEYS].sort());
      for (const k of RECORD_KEYS) expect(rec[k], `${rec.id}.${k}`).not.toBe(undefined);
    }
    expect(VENDORS.claude.resumableAnswer).toBe(true);
    expect(VENDORS.codex.resumableAnswer).toBe(true);
    expect(VENDORS.agy.resumableAnswer).toBe(true);
    expect(UNKNOWN.resumableAnswer).toBe(false);
    expect(vendorOf('zzz').resumableAnswer).toBe(false);
    expect(VENDORS.claude.compactFirst).toBe(true);
    expect(VENDORS.codex.compactFirst).toBe(true);
    expect(VENDORS.agy.compactFirst).toBe(true);
    expect(UNKNOWN.compactFirst).toBe(false);
    expect(vendorOf('zzz').compactFirst).toBe(false);
  });

  it('turnSource и haPrefix не повторяются', () => {
    for (const key of ['turnSource', 'haPrefix']) {
      const values = Object.values(VENDORS).map((r) => r[key]).filter((v) => v !== null);
      expect(new Set(values).size).toBe(values.length);
    }
  });

  it('vendorOf: пусто → claude, известный → запись, чужой → unknown с его id', () => {
    expect(vendorOf('').id).toBe('claude');
    expect(vendorOf(undefined).id).toBe('claude');
    expect(vendorOf(null).id).toBe('claude');
    expect(vendorOf('codex')).toBe(VENDORS.codex);
    expect(vendorOf('zzz')).toMatchObject({ id: 'zzz', name: 'zzz', inputBox: null, strict: true, dialog: false, openNew: null });
    // Имя свойства прототипа — тоже чужой агент, не запись.
    expect(vendorOf('constructor').inputBox).toBe(null);
  });

  it('имена для людей', () => {
    expect(Object.values(VENDORS).map((r) => r.name)).toEqual(['Claude', 'Codex', 'Antigravity']);
  });

  it('guardTurnIdOf: agy без turnId — idle:<turnAt>, codex — turnId, claude и unknown — null', () => {
    expect(guardTurnIdOf({ vendor: 'agy', turnAt: 7 })).toBe('idle:7');
    expect(guardTurnIdOf({ vendor: 'agy' })).toBe('idle:0');
    expect(guardTurnIdOf({ vendor: 'agy', turnId: 't1', turnAt: 7 })).toBe('t1');
    expect(guardTurnIdOf({ vendor: 'codex', turnId: 'c1' })).toBe('c1');
    expect(guardTurnIdOf({ vendor: '', turnId: 'x' })).toBe(null);
    expect(guardTurnIdOf({ vendor: 'zzz', turnId: 'x' })).toBe(null);
    expect(guardTurnIdOf(null)).toBe(null);
  });

  it('openNewVendors, маршрут и команда', () => {
    expect(openNewVendors().map((r) => r.id)).toEqual(['codex', 'agy']);
    expect(newRoute(VENDORS.agy)).toBe('/claude-wt/agy-new');
    expect(newCommandName(VENDORS.codex)).toBe('claude-codex-new');
  });

  it('codex.validTurn принимает активный ход без turnId', () => {
    expect(VENDORS.codex.validTurn({ state: 'active', source: 'codex-choices', humanAt: 100 })).toBe(true);
    expect(VENDORS.codex.validTurn({ state: 'review', source: 'codex-choices', humanAt: 100 })).toBe(false);
  });
});
