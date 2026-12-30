import { describe, it, expect, vi } from 'vitest';
import { createAnswerWindow, parseView, answerRow, tailRow, actionRow } from './answer-window.js';

const body = (over = {}) => ({
  hwnd: 77, boot: 'b1', seq: 1, id: 'sess-1', view: 'choices', letters: ['a', 'b', 'c'],
  n: 1, ready: false, last: null, field: '', ...over,
});
/** Что на клавишах: `do` и аргумент, удержание после `/`. */
const short = (row) => row.map((a) => (a ? [a.do, a.arg, a.hold && `/${a.hold.do}`].filter(Boolean).join(' ') : null));
const labels = (row) => row.map((a) => a?.label ?? null);
const ACTIONS = ['seen /end', 'next /prev', 'open', 'snooze', 'status'];
// У закрытой сессии пикер отклоняет «закрыть», snooze и status.
const CLOSED_ACTIONS = ['seen', 'next /prev', 'open', null, null];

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
    // Запоздавший POST прошлого запуска живой пикер не запирает: его повтор проходит.
    win.accept(body({ seq: 99 }));
    win.accept(body({ boot: 'b2', seq: 1, id: 'after-restart' }));
    expect(win.active().id).toBe('after-restart');
  });

  it('sessionClosed: поля нет или false — тот же вид; смена будит долгий опрос', () => {
    const { win, onChange } = setup();
    win.accept(body());
    expect(win.active().sessionClosed).toBe(false);
    win.accept(body({ sessionClosed: false }));
    expect(onChange).toHaveBeenCalledTimes(1);
    win.accept(body({ seq: 2, sessionClosed: true }));
    expect(win.active().sessionClosed).toBe(true);
    win.accept(body({ seq: 2, sessionClosed: true }));
    expect(onChange).toHaveBeenCalledTimes(2);
    win.accept(body({ seq: 3 }));
    expect(win.active().sessionClosed).toBe(false);
    expect(onChange).toHaveBeenCalledTimes(3);
  });

  it('readOnly: поля нет или false — тот же вид; смена будит долгий опрос', () => {
    const { win, onChange } = setup();
    win.accept(body());
    expect(win.active().readOnly).toBe(false);
    win.accept(body({ readOnly: false }));
    expect(onChange).toHaveBeenCalledTimes(1);
    win.accept(body({ seq: 2, readOnly: true }));
    expect(win.active().readOnly).toBe(true);
    expect(onChange).toHaveBeenCalledTimes(2);
  });

  it('canSnooze: по умолчанию !sessionClosed, смена будит долгий опрос, не boolean — false', () => {
    const { win, onChange } = setup();
    win.accept(body());
    expect(win.active().canSnooze).toBe(true);
    win.accept(body({ canSnooze: true }));
    expect(onChange).toHaveBeenCalledTimes(1);
    win.accept(body({ seq: 2, sessionClosed: true }));
    expect(win.active().canSnooze).toBe(false);
    expect(onChange).toHaveBeenCalledTimes(2);
    win.accept(body({ seq: 3, sessionClosed: true, canSnooze: true }));
    expect(win.active().canSnooze).toBe(true);
    expect(onChange).toHaveBeenCalledTimes(3);
    for (const bad of ['true', 1, null]) {
      expect(win.accept(body({ seq: 4, canSnooze: bad }))).toBe(false);
    }
    expect(win.active().canSnooze).toBe(true);
  });

  it('кривое тело — false и прежний вид; тексты из тела не хранятся', () => {
    const { win } = setup();
    win.accept(body({ question: 'секретный текст' }));
    expect(JSON.stringify(win.active())).not.toContain('секретный');
    for (const bad of [null, {}, body({ hwnd: '77' }), body({ boot: '' }), body({ seq: -1 }), body({ id: 5 }),
      body({ view: 'review' }), body({ letters: 'ab' }), body({ letters: ['длинный'] }), body({ n: 1.5 }),
      body({ ready: 'yes' }), body({ last: 'q w' }), body({ field: 'other' }),
      body({ sessionClosed: 'true' }), body({ sessionClosed: 1 }), body({ sessionClosed: null }),
      body({ readOnly: 'true' }), body({ readOnly: 1 }), body({ readOnly: null })]) {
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

  it('закрытая сессия без вопросов — без «закрыть», snooze и status; show на месте', () => {
    const view = body({ view: 'none', letters: [], n: null, sessionClosed: true });
    const row = answerRow(view);
    expect(short(row)).toEqual(CLOSED_ACTIONS);
    expect(row[0]).not.toHaveProperty('holdIcon');
    expect(row[0]).not.toHaveProperty('hold');
    expect(actionRow(view)).toEqual(row);
  });

  it('закрытая сессия с canSnooze: true — snooze на месте 4, без «закрыть» и status', () => {
    const view = body({ view: 'none', letters: [], n: null, sessionClosed: true, readOnly: true, canSnooze: true });
    const row = answerRow(view);
    expect(short(row)).toEqual(['seen', 'next /prev', 'open', 'snooze', null]);
    expect(row[0]).not.toHaveProperty('hold');
    expect(row[3]).toMatchObject({ icon: 'clock', label: 'snooze', do: 'snooze' });
    expect(actionRow(view)).toEqual(row);
    // С canSnooze: false (обычная History) — пусто на месте 4.
    const history = body({ view: 'none', letters: [], n: null, sessionClosed: true, canSnooze: false });
    expect(short(actionRow(history))).toEqual(CLOSED_ACTIONS);
    // Живая с явным canSnooze: false — snooze скрыт, status на месте.
    expect(short(actionRow(body({ view: 'none', canSnooze: false })))).toEqual(['seen /end', 'next /prev', 'open', null, 'status']);
  });

  it('закрытая сессия с вопросами — те же варианты, комментарий и Enter', () => {
    expect(answerRow(body({ sessionClosed: true }))).toEqual(answerRow(body()));
    const ready = { ready: true, last: 'b' };
    expect(answerRow(body({ ...ready, sessionClosed: true }))).toEqual(answerRow(body(ready)));
  });

  it('кадр только для чтения — без status, остальное прежнее; у закрытой убрано всё её', () => {
    const none = { view: 'none', letters: [], n: null };
    const row = answerRow(body({ ...none, readOnly: true }));
    expect(short(row)).toEqual(['seen /end', 'next /prev', 'open', 'snooze', null]);
    expect(actionRow(body({ ...none, readOnly: true }))).toEqual(row);
    expect(short(answerRow(body({ ...none, readOnly: true, sessionClosed: true })))).toEqual(CLOSED_ACTIONS);
    expect(tailRow(body({ readOnly: true }))).toEqual(tailRow(body()));
    // Общий ряд действий этим не портится.
    expect(short(answerRow(body(none)))).toEqual(ACTIONS);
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

  it('в Answer — просмотрено/закрыть и следующая/предыдущая; при поле пуста клавиша 6, на экране menu обе', () => {
    expect(short(tailRow(body()))).toEqual(['seen /end', 'next /prev']);
    expect(short(tailRow(body({ field: 'text' })))).toEqual([null, 'next /prev']);
    expect(short(tailRow(body({ field: 'menu' })))).toEqual([null, null]);
  });

  it('закрытая сессия — «просмотрено» без удержания и значка удержания', () => {
    const [seen, next] = tailRow(body({ sessionClosed: true }));
    expect(short([seen, next])).toEqual(['seen', 'next /prev']);
    expect(seen.icon).toBe('eye');
    expect(seen).not.toHaveProperty('holdIcon');
    expect(short(tailRow(body({ field: 'text', sessionClosed: true })))).toEqual([null, 'next /prev']);
    expect(short(tailRow(body({ field: 'menu', sessionClosed: true })))).toEqual([null, null]);
  });
});
