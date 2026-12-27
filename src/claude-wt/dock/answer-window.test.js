import { describe, it, expect, vi } from 'vitest';
import { createAnswerWindow, parseView, answerRow, tailRow } from './answer-window.js';

const body = (over = {}) => ({
  hwnd: 77, boot: 'b1', seq: 1, id: 'sess-1', view: 'choices', letters: ['a', 'b', 'c'],
  n: 1, ready: false, last: null, field: '', ...over,
});
/** Что на клавишах: `do` и аргумент, удержание после `/`. */
const short = (row) => row.map((a) => (a ? [a.do, a.arg, a.hold && `/${a.hold.do}`].filter(Boolean).join(' ') : null));
const labels = (row) => row.map((a) => a?.label ?? null);
const ACTIONS = ['seen /end', 'next /prev', 'open', 'snooze', 'status'];

describe('createAnswerWindow', () => {
  const setup = () => {
    const world = { active: 77 };
    const onChange = vi.fn();
    const win = createAnswerWindow({ winMan: { getActiveWindowId: () => world.active }, onChange });
    return { world, onChange, win };
  };

  it('вид действует, пока активно его окно; id null — Answer закрыт', () => {
    const { world, win } = setup();
    expect(win.active()).toBe(null);
    expect(win.accept(body())).toBe(true);
    expect(win.active()).toMatchObject({ id: 'sess-1', boot: 'b1', seq: 1 });
    world.active = 5; // другое окно, в том числе когда пикер убит
    expect(win.active()).toBe(null);
    world.active = 77;
    win.accept(body({ seq: 2, id: null }));
    expect(win.active()).toBe(null);
  });

  it('повтор того же вида долгий опрос не будит, смена — будит', () => {
    const { win, onChange } = setup();
    win.accept(body());
    win.accept(body());
    expect(onChange).toHaveBeenCalledTimes(1);
    win.accept(body({ seq: 2, n: 2 }));
    expect(onChange).toHaveBeenCalledTimes(2);
  });

  it('старый seq того же запуска пропускается, новый boot принимается с любым seq', () => {
    const { win } = setup();
    win.accept(body({ seq: 9 }));
    expect(win.accept(body({ seq: 8, id: 'late' }))).toBe(true);
    expect(win.active().id).toBe('sess-1');
    win.accept(body({ boot: 'b2', seq: 1, id: 'after-restart' }));
    expect(win.active()).toMatchObject({ id: 'after-restart', boot: 'b2', seq: 1 });
    // Запоздавшие POST прошлых запусков, в том числе позапрошлого.
    win.accept(body({ boot: 'b3', id: 'third' }));
    expect(win.accept(body({ seq: 99 }))).toBe(true);
    expect(win.accept(body({ boot: 'b2', seq: 99 }))).toBe(true);
    expect(win.active().id).toBe('third');
  });

  it('кривое тело — false и прежний вид; тексты из тела не хранятся', () => {
    const { win } = setup();
    win.accept(body({ question: 'секретный текст' }));
    expect(JSON.stringify(win.active())).not.toContain('секретный');
    for (const bad of [null, {}, body({ hwnd: '77' }), body({ boot: '' }), body({ seq: -1 }), body({ id: 5 }),
      body({ view: 'review' }), body({ letters: 'ab' }), body({ letters: ['длинный'] }), body({ n: 1.5 }),
      body({ ready: 'yes' }), body({ last: 'q w' }), body({ field: 'other' })]) {
      expect(win.accept(bad)).toBe(false);
    }
    expect(win.active().id).toBe('sess-1');
    expect(parseView(body({ id: null, n: null, letters: [], view: 'none' }))).not.toBe(null);
  });
});

describe('answerRow по таблице дизайна', () => {
  it('вопросы — варианты, удержание открывает комментарий', () => {
    const row = answerRow(body());
    expect(labels(row)).toEqual(['1a', '1b', '1c', null, null]);
    expect(short(row)).toEqual(['pick a /comment', 'pick b /comment', 'pick c /comment', null, null]);
    expect(row[1].hold).toEqual({ do: 'comment', arg: 'b' });
  });

  it('всё отвечено — Enter на месте последнего выбора', () => {
    expect(short(answerRow(body({ ready: true, last: 'b' })))).toEqual([null, 'enter', null, null, null]);
    // Буквы последнего выбора нет среди вариантов — по алфавиту; нет и там — клавиша 1.
    expect(short(answerRow(body({ ready: true, last: 'c', letters: [] })))).toEqual([null, null, 'enter', null, null]);
    expect(short(answerRow(body({ ready: true, last: 'z' })))).toEqual(['enter', null, null, null, null]);
  });

  it('открыто поле — Enter и Esc; экран snooze/status — только Esc', () => {
    expect(short(answerRow(body({ field: 'text' })))).toEqual([null, 'enter', 'esc', null, null]);
    expect(short(answerRow(body({ field: 'menu' })))).toEqual([null, null, 'esc', null, null]);
  });

  it('без вопросов — ряд действий', () => {
    const row = answerRow(body({ view: 'none', letters: [], n: null }));
    expect(short(row)).toEqual(ACTIONS);
    expect(labels(row).slice(2)).toEqual(['show', 'snooze', 'status']);
  });

  it('диалог — цифры, удержание равно нажатию', () => {
    const row = answerRow(body({ view: 'dialog', letters: ['1', '2', '3'], n: null }));
    expect(labels(row)).toEqual(['1', '2', '3', null, null]);
    expect(short(row)).toEqual(['option 1', 'option 2', 'option 3', null, null]);
  });
});

describe('tailRow', () => {
  it('вне Answer — список и Answer с числом', () => {
    expect(tailRow(null, 3).map((a) => [a.do, a.icon, a.badge])).toEqual([['list', 'list', undefined], ['answers', 'msg', 3]]);
  });

  it('в Answer — просмотрено/закрыть и следующая/предыдущая; при поле клавиша 6 пустая', () => {
    expect(short(tailRow(body()))).toEqual(['seen /end', 'next /prev']);
    expect(short(tailRow(body({ field: 'text' })))).toEqual([null, 'next /prev']);
    expect(short(tailRow(body({ field: 'menu' })))).toEqual([null, 'next /prev']);
  });
});
