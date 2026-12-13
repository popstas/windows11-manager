/** Context size label for the panel: 243k, 1.2M. Copy of the picker's `formatTokens`. No I/O. */

/**
 * Thousands rounded to whole `k`; from 999 500 (which would round to `1000k`)
 * millions with one decimal. Zero and junk read as `0k`: callers decide
 * whether to show a number at all.
 */
function formatTokens(n) {
  if (typeof n !== 'number' || !(n > 0)) return '0k';
  if (n >= 999_500) return `${(n / 1_000_000).toFixed(1)}M`;
  return `${Math.round(n / 1000)}k`;
}

export { formatTokens };
