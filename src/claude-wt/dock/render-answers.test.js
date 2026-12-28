import { describe, it, expect } from 'vitest';
import { answerSvg, keySvg } from './render-answers.js';
import { tailRow } from './answer-window.js';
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
    for (const [label, kind] of [['1a', 'option'], ['99d', 'option'], ['100a', 'option'], ['999z', 'option'], ['999m', 'option'], ['Enter', 'enter']]) {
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

  it('у команды свой фон: не ответ, не Enter и не слот', () => {
    const slots = ['active', 'question', 'review', 'idle', 'closed', 'empty']
      .map((status) => bg(slotSvg({ slot: 1, title: 'x', cwd: '/x', status })));
    const command = bg(answerSvg('log', 'command'));
    expect(command).not.toBe(bg(answerSvg('1a', 'option')));
    expect(command).not.toBe(bg(answerSvg('Enter', 'enter')));
    expect(command).not.toBe(bg(answerSvg('', 'blank')));
    expect(slots).not.toContain(command);
  });

  it('надпись команды ужимается и влезает', () => {
    for (const label of ['log', 'brs', 'head', 'close', 'compact', 'worklog']) {
      const [, size, text] = answerSvg(label, 'command').match(/font-size="(\d+)"[^>]*>([^<]*)</);
      expect(text).toBe(label);
      expect(textW(label, Number(size))).toBeLessThanOrEqual(112);
    }
  });

  it('длинная команда переносится по правилам имени слота, целиком и в ширину', () => {
    const texts = (svg) => [...svg.matchAll(/font-size="(\d+)"[^>]*>([^<]*)</g)].map((m) => [Number(m[1]), m[2]]);
    const lines = texts(answerSvg('head-session', 'command'));
    expect(lines.map(([, t]) => t)).toEqual(['head-', 'session']);
    for (const [size, text] of lines) expect(textW(text, size)).toBeLessThanOrEqual(112);
    const long = texts(answerSvg('очень-длинная-надпись-команды', 'command'));
    expect(long.map(([, t]) => t).join('')).toBe('очень-длинная-надпись-команды');
    for (const [size, text] of long) expect(textW(text, size)).toBeLessThanOrEqual(112);
    // Короткая — одной строкой и крупно, как раньше.
    const [[size, text]] = texts(answerSvg('log', 'command'));
    expect(text).toBe('log');
    expect(size).toBeGreaterThanOrEqual(40);
  });

  it('«Ждёт меня»: стрелка отдельной строкой, имя — как на слоте, без -head', () => {
    const texts = [...answerSvg('→ dock-context-head', 'goto').matchAll(/font-size="(\d+)"[^>]*>([^<]*)</g)]
      .map((m) => [Number(m[1]), m[2]]);
    expect(texts[0][1]).toBe('→');
    expect(texts.slice(1).map(([, t]) => t).join('')).toBe('dock-context');
    for (const [size, text] of texts) expect(textW(text, size)).toBeLessThanOrEqual(112);
  });
});

describe('answerSvg: ответ с Enter и пункт диалога', () => {
  it('свои фоны, не как у остальных клавиш и слотов', () => {
    const slots = ['active', 'question', 'review', 'idle', 'closed', 'empty']
      .map((status) => bg(slotSvg({ slot: 1, title: 'x', cwd: '/x', status })));
    const others = ['option', 'enter', 'command', 'blank'].map((kind) => bg(answerSvg('x', kind)));
    const reply = bg(answerSvg('да', 'reply'));
    const dialog = bg(answerSvg('1 Yes', 'dialog'));
    expect(reply).not.toBe(dialog);
    for (const color of [reply, dialog]) {
      expect(slots).not.toContain(color);
      expect(others).not.toContain(color);
    }
  });

  it('пункт диалога: номер крупно и текст в несколько строк, всё влезает', () => {
    const svg = answerSvg('2 Yes, and always allow access to this project', 'dialog');
    const texts = [...svg.matchAll(/font-size="(\d+)"[^>]*>([^<]*)</g)].map(([, size, text]) => ({ size: Number(size), text }));
    expect(texts[0].text).toBe('2');
    expect(texts.slice(1).map((t) => t.text).join(' ')).toBe('Yes, and always allow access to this project');
    expect(texts.length).toBeGreaterThan(2);
    for (const { size, text } of texts) expect(textW(text, size)).toBeLessThanOrEqual(112);
    const ys = [...svg.matchAll(/ y="(\d+)"/g)].map(([, y]) => Number(y));
    expect(Math.max(...ys)).toBeLessThanOrEqual(124);
  });

  it('пункт диалога, который не влез, — с многоточием', () => {
    const svg = answerSvg(`1 ${'очень длинный пункт '.repeat(10)}`, 'dialog');
    const texts = [...svg.matchAll(/>([^<]+)<\/text>/g)].map(([, t]) => t);
    expect(texts.length).toBe(4);
    expect(texts[3].endsWith('...')).toBe(true);
  });
});

describe('keySvg: «просмотрено» без удержания', () => {
  const open = keySvg(tailRow({ field: '' })[0]);
  const closed = keySvg(tailRow({ field: '', sessionClosed: true })[0]);
  const icons = (svg) => svg.match(/<g [^>]*>.*?<\/g>/g) ?? [];

  it('значок тот же и так же яркий, пропал только значок удержания', () => {
    expect(icons(open)).toHaveLength(2);
    expect(icons(closed)).toEqual(icons(open).slice(0, 1));
  });
});

