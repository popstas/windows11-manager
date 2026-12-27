import { describe, it, expect } from 'vitest';
import { notifyCardSvg, cardLayout } from './render-notify-card.js';

const card = (over = {}) => ({ id: 'a', who: 'ccfzf-picker', type: 'alert', text: 'Нужен nb на 1 мин', ...over });
const svg = (over, more = 0) => notifyCardSvg({ card: card(over), more });

/** Каждый `<` открывает тег, каждый `&` — сущность. */
const wellFormed = (s) => !/&(?!amp;|lt;|gt;|quot;|apos;)/.test(s) && !/<(?!\/?(svg|rect|text|circle))/.test(s);

describe('notifyCardSvg', () => {
  it.each([['alert', '#c62828'], ['busy', '#b06a35'], ['success', '#2e7d32']])('фон %s — %s', (type, color) => {
    expect(svg({ type })).toContain(`<rect width="128" height="128" fill="${color}"/>`);
  });

  it('сверху кто просит, ниже текст', () => {
    const out = svg();
    expect(out).toContain('>ccfzf-picker</text>');
    expect(out).toContain('>Нужен</text>');
    expect(out).not.toContain('<circle');
  });

  it('кириллица, `&`, `<` и длинное слово дают цельный SVG', () => {
    const out = svg({ who: 'a<b>&"c"', text: `Я & <nb> ${'щ'.repeat(40)}` });
    expect(wellFormed(out)).toBe(true);
    expect(out).toContain('a&lt;b&gt;&amp;&quot;c&quot;');
    expect(out).toContain('&lt;nb&gt;');
  });

  it('`+1` — кругом в правом верхнем углу', () => {
    const out = svg({}, 1);
    expect(out).toContain('<circle cx="110" cy="18" r="13" fill="#18181a"/>');
    expect(out).toMatch(/text-anchor="middle" font-weight="bold">\+1<\/text>/);
    expect(cardLayout({ card: card({ who: 'очень-длинное-имя-проекта' }), more: 1 }).who).toMatch(/\.\.\.$/);
  });
});
