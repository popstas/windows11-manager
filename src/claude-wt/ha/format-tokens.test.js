import { describe, it, expect } from 'vitest';
import { formatTokens } from './format-tokens.js';

describe('formatTokens', () => {
  it('тысячи — `243k`, от 999 500 — миллионы с десятой', () => {
    expect([243000, 149999, 999499, 999500, 1200000, 1000000].map(formatTokens))
      .toEqual(['243k', '150k', '999k', '1.0M', '1.2M', '1.0M']);
  });

  it('ноль и мусор — `0k`', () => {
    expect([0, -1, NaN, null, undefined, '5', 'x'].map(formatTokens)).toEqual(Array(7).fill('0k'));
  });
});
