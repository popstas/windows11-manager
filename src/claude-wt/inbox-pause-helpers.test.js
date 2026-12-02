import { describe, it, expect } from 'vitest';
import { INBOX_MARKER, clockLabel, parsePauseMinutes, pauseLine, pauseRequestBody } from './inbox-pause-helpers.js';

describe('parsePauseMinutes', () => {
  it('нет значения — пауза до resume', () => {
    for (const empty of [undefined, null, '', '  ', {}, { minutes: null }, '{}']) {
      expect(parsePauseMinutes(empty)).toEqual({ minutes: null });
    }
  });

  it('число, числовая строка и тело http дают минуты', () => {
    expect(parsePauseMinutes(30)).toEqual({ minutes: 30 });
    expect(parsePauseMinutes('240')).toEqual({ minutes: 240 });
    expect(parsePauseMinutes({ minutes: 30 })).toEqual({ minutes: 30 });
    expect(parsePauseMinutes({ minutes: '15' })).toEqual({ minutes: 15 });
    expect(parsePauseMinutes('{"minutes":5}')).toEqual({ minutes: 5 });
  });

  it('потолок — неделя: 10080 проходит, 10081 и больше — ошибка', () => {
    expect(parsePauseMinutes(10080)).toEqual({ minutes: 10080 });
    expect(parsePauseMinutes('10080')).toEqual({ minutes: 10080 });
    for (const big of [10081, 1e15, '1e15', { minutes: 10081 }]) {
      expect(parsePauseMinutes(big)).toEqual({ error: 'minutes must be a positive number up to 10080' });
    }
  });

  it('всё остальное — ошибка с одним и тем же текстом', () => {
    for (const bad of [0, -5, 'abc', { minutes: 'x' }, { minutes: 0 }, { minutes: '' }, NaN, Infinity, true, [], '{oops']) {
      expect(parsePauseMinutes(bad)).toEqual({ error: 'minutes must be a positive number up to 10080' });
    }
  });
});

describe('pauseLine', () => {
  it('без паузы и бессрочная — только флаг', () => {
    expect(pauseLine({ paused: false, until: null })).toBe('@@w11m-inbox {"paused":false}');
    expect(pauseLine({ paused: true, until: null })).toBe('@@w11m-inbox {"paused":true}');
  });

  it('с концом — ещё until и метка времени', () => {
    expect(pauseLine({ paused: true, until: 1000 }, () => '14:30'))
      .toBe('@@w11m-inbox {"paused":true,"until":1000,"label":"14:30"}');
  });

  it('метка по умолчанию — локальное HH:MM', () => {
    const until = new Date(2026, 11, 2, 9, 5).getTime();
    expect(clockLabel(until)).toBe('09:05');
    expect(pauseLine({ paused: true, until })).toBe(`${INBOX_MARKER}{"paused":true,"until":${until},"label":"09:05"}`);
  });
});

describe('pauseRequestBody', () => {
  it('без аргумента тело пустое — пауза до resume', () => {
    expect(pauseRequestBody(undefined)).toEqual({});
  });

  it('число из командной строки уходит числом', () => {
    expect(pauseRequestBody('30')).toEqual({ minutes: 30 });
    expect(pauseRequestBody('0.5')).toEqual({ minutes: 0.5 });
  });

  it('не число уходит строкой, а не null: служба ответит 400, а не включит бессрочную паузу', () => {
    for (const bad of ['abc', 'Infinity', '1e999']) {
      const body = pauseRequestBody(bad);
      expect(body).toEqual({ minutes: bad });
      expect(parsePauseMinutes(body)).toEqual({ error: 'minutes must be a positive number up to 10080' });
    }
  });
});
