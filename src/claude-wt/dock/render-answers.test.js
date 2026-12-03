import { describe, it, expect } from 'vitest';
import { answerSvg } from './render-answers.js';
import { slotSvg, textW } from './render.js';

const bg = (svg) => svg.match(/<rect[^>]*fill="(#[0-9a-f]{6})"/)[1];

describe('answerSvg', () => {
  it('ровно 128 на 128', () => {
    for (const svg of [answerSvg('1a', 'option'), answerSvg('Enter', 'enter'), answerSvg('', 'blank')]) {
      // Корень, а не фоновый `<rect>` с теми же числами.
      expect(svg).toMatch(/^<svg [^>]*\bwidth="128" height="128"/);
      expect(svg).toContain('viewBox="0 0 128 128"');
    }
  });

  it('у ответа и Enter свои фоны, и ни один не похож на слот', () => {
    const slots = ['active', 'question', 'review', 'idle', 'closed', 'empty']
      .map((status) => bg(slotSvg({ slot: 1, title: 'x', cwd: '/x', status })));
    const option = bg(answerSvg('1a', 'option'));
    const enter = bg(answerSvg('Enter', 'enter'));
    expect(option).not.toBe(enter);
    expect(slots).not.toContain(option);
    expect(slots).not.toContain(enter);
  });

  it('надпись крупная и влезает в кнопку', () => {
    for (const [label, kind] of [['1a', 'option'], ['99d', 'option'], ['Enter', 'enter']]) {
      const [, size, text] = answerSvg(label, kind).match(/font-size="(\d+)"[^>]*>([^<]*)</);
      expect(text).toBe(label);
      expect(Number(size)).toBeGreaterThanOrEqual(36);
      expect(textW(label, Number(size))).toBeLessThanOrEqual(112);
    }
  });

  it('текст экранирован', () => {
    const svg = answerSvg('<&"', 'option');
    expect(svg).toContain('&lt;&amp;&quot;');
  });

  it('у пустой клавиши нет <text: по нему плагин отличает пустую', () => {
    expect(answerSvg('1a', 'blank')).not.toContain('<text');
    expect(answerSvg('1a', 'option')).toContain('<text');
    expect(answerSvg('Enter', 'enter')).toContain('<text');
  });
});
