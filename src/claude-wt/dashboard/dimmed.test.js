import { describe, it, expect } from 'vitest';
import { isStale, isDimmed, staleHoursOf, STALE_HOURS, DIM_OPACITY, compactStaleMinutesOf, COMPACT_STALE_MINUTES } from './dimmed.js';
import { mergeClaudeWtConfig } from '../daemon-helpers.js';

const NOW = 1_800_000_000;
const H = 3600;

describe('isStale — порог как у пикера (stale-items.js)', () => {
  it('ровно порог — устарела, на секунду меньше — нет', () => {
    expect(isStale({ lastActivity: NOW - 2 * H }, NOW, 2)).toBe(true);
    expect(isStale({ lastActivity: NOW - 2 * H + 1 }, NOW, 2)).toBe(false);
  });

  it('свежая — нет', () => {
    expect(isStale({ lastActivity: NOW - 60 }, NOW, 2)).toBe(false);
  });

  it('неизвестное время — не старое: 0, null, нет поля, строка, NaN', () => {
    for (const lastActivity of [0, null, undefined, '123', NaN, -5]) {
      expect(isStale({ lastActivity }, NOW, 2)).toBe(false);
    }
  });

  it('будущее время — не старое', () => {
    expect(isStale({ lastActivity: NOW + 10 * H }, NOW, 2)).toBe(false);
  });

  it('дробный порог', () => {
    expect(isStale({ lastActivity: NOW - 30 * 60 }, NOW, 0.5)).toBe(true);
    expect(isStale({ lastActivity: NOW - 29 * 60 }, NOW, 0.5)).toBe(false);
  });

  it('порог 0 или мусор — никогда', () => {
    expect(isStale({ lastActivity: NOW - 100 * H }, NOW, 0)).toBe(false);
    expect(isStale({ lastActivity: NOW - 100 * H }, NOW, NaN)).toBe(false);
  });
});

describe('isDimmed', () => {
  it('свёрнутое окно гаснет и у свежей сессии', () => {
    expect(isDimmed({ lastActivity: NOW - 5, minimized: true }, NOW, 2)).toBe(true);
  });

  it('свёрнутость — только признак списка, не bounds слота', () => {
    // В слоте у свёрнутого окна прежний прямоугольник: форма реальной сессии.
    const s = { lastActivity: NOW - 5, bounds: { x: 100, y: 100, width: 800, height: 600 }, minimized: true };
    expect(isDimmed(s, NOW, 2)).toBe(true);
    expect(isDimmed({ ...s, minimized: false }, NOW, 2)).toBe(false);
  });

  it('устаревшая гаснет, свежая развёрнутая — нет', () => {
    expect(isDimmed({ lastActivity: NOW - 3 * H, minimized: false }, NOW, 2)).toBe(true);
    expect(isDimmed({ lastActivity: NOW - 60, minimized: false }, NOW, 2)).toBe(false);
  });

  it('без данных — не гаснет', () => {
    expect(isDimmed({}, NOW, 2)).toBe(false);
    expect(isDimmed(null, NOW, 2)).toBe(false);
  });
});

describe('порог из конфига', () => {
  it('порог как у пикера (2 часа), прозрачность 0.3 (решение Стаса 06.12)', () => {
    expect(STALE_HOURS).toBe(2);
    expect(DIM_OPACITY).toBe(0.3);
  });

  it('staleHoursOf: положительное число как есть, остальное — умолчание', () => {
    expect(staleHoursOf(6)).toBe(6);
    expect(staleHoursOf('3')).toBe(3);
    expect(staleHoursOf(0.25)).toBe(0.25);
    for (const v of [0, -1, NaN, 'abc', null, undefined, Infinity]) expect(staleHoursOf(v)).toBe(STALE_HOURS);
  });

  it('claudeWt.dashboard.staleHours читается через mergeClaudeWtConfig', () => {
    expect(mergeClaudeWtConfig({ dashboard: { staleHours: 5 } }).dashboard.staleHours).toBe(5);
    expect(mergeClaudeWtConfig({}).dashboard.staleHours).toBe(STALE_HOURS);
    expect(mergeClaudeWtConfig(undefined).dashboard.staleHours).toBe(STALE_HOURS);
    expect(mergeClaudeWtConfig({ dashboard: { staleHours: 'x' } }).dashboard.staleHours).toBe(STALE_HOURS);
  });
});

describe('сжатая и не продолженная сессия (compactAt)', () => {
  const M = 60;
  const compacted = (age, extra = {}) => ({ lastActivity: NOW - 60 * M, agentCompactAt: NOW - age, agentState: 'idle', ...extra });

  it('10 минут после сжатия — гаснет, 9 — нет', () => {
    expect(isDimmed(compacted(9 * M), NOW, 2, 10)).toBe(false);
    expect(isDimmed(compacted(10 * M), NOW, 2, 10)).toBe(true);
  });

  it('сжатие — активность: пока порог не вышел, давнее lastActivity не гасит', () => {
    expect(isDimmed(compacted(9 * M, { lastActivity: NOW - 5 * H }), NOW, 2, 10)).toBe(false);
  });

  it('продолженная после сжатия (новый ход или идёт работа) — прежнее правило', () => {
    expect(isDimmed(compacted(30 * M, { agentTurnAt: NOW - 5 * M }), NOW, 2, 10)).toBe(false);
    expect(isDimmed(compacted(30 * M, { agentState: 'active' }), NOW, 2, 10)).toBe(false);
    expect(isDimmed(compacted(30 * M, { agentTurnAt: NOW - 40 * M }), NOW, 2, 10)).toBe(true);
  });

  it('без compactAt — прежнее правило', () => {
    expect(isDimmed({ lastActivity: NOW - 60 * M, agentCompactAt: 0 }, NOW, 2, 10)).toBe(false);
    expect(isDimmed({ lastActivity: NOW - 2 * H }, NOW, 2, 10)).toBe(true);
  });

  it('порог по умолчанию — 10 минут, мусор в конфиге — умолчание', () => {
    expect(COMPACT_STALE_MINUTES).toBe(10);
    expect(isDimmed(compacted(10 * M), NOW, 2)).toBe(true);
    expect(compactStaleMinutesOf(3)).toBe(3);
    expect(compactStaleMinutesOf('5')).toBe(5);
    for (const v of [0, -1, 'x', null, undefined, Infinity]) expect(compactStaleMinutesOf(v)).toBe(10);
  });

  it('claudeWt.dashboard.compactStaleMinutes проходит через конфиг', () => {
    expect(mergeClaudeWtConfig({}).dashboard.compactStaleMinutes).toBe(10);
    expect(mergeClaudeWtConfig({ dashboard: { compactStaleMinutes: 3 } }).dashboard.compactStaleMinutes).toBe(3);
  });
});
