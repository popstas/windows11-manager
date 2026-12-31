import { describe, it, expect } from 'vitest';
import { expandSnoozed, isWaiting, waitingSessions, oldestWaiting } from './waiting.js';

const s = (over = {}) => ({
  id: 'a', label: 'alpha', open: true, windowId: 10, agentState: 'review', agentSeen: false, lastActivity: 100, ...over,
});

describe('isWaiting', () => {
  it('непросмотренный review ждёт, просмотренный — нет', () => {
    expect(isWaiting(s())).toBe(true);
    expect(isWaiting(s({ agentSeen: true }))).toBe(false);
  });

  it('без открытого окна на этой машине не ждёт', () => {
    expect(isWaiting(s({ open: false }))).toBe(false);
    expect(isWaiting(s({ windowId: null }))).toBe(false);
  });

  it('вопрос разрешения и AskUserQuestion ждут, пока не просмотрены', () => {
    expect(isWaiting(s({ agentState: 'question' }))).toBe(true);
    expect(isWaiting(s({ agentState: 'question', agentSeen: true }))).toBe(false);
    expect(isWaiting(s({ agentState: 'active', agentQuestionOpen: true }))).toBe(true);
    expect(isWaiting(s({ agentState: 'active' }))).toBe(false);
  });

  it('idle ждёт только после уведомления', () => {
    expect(isWaiting(s({ agentState: 'idle', agentEvent: 'attention' }))).toBe(true);
    expect(isWaiting(s({ agentState: 'idle', agentEvent: 'compact' }))).toBe(false);
  });

  it('тихий ход не зовёт, если нетихий итог просмотрен', () => {
    expect(isWaiting(s({ agentQuiet: true }))).toBe(false);
    expect(isWaiting(s({ agentQuiet: true, agentLoudUnseen: true }))).toBe(true);
  });

  it('готовый ребёнок не зовёт, его вопрос зовёт', () => {
    const kids = new Set(['a']);
    expect(isWaiting(s(), kids)).toBe(false);
    expect(isWaiting(s({ agentState: 'question' }), kids)).toBe(true);
  });

  it('готовая погашенная не зовёт, её вопрос зовёт, «непросмотрено» сильнее', () => {
    const dim = new Set(['a']);
    expect(isWaiting(s(), new Set(), dim)).toBe(false);
    expect(isWaiting(s({ agentState: 'idle', agentEvent: 'attention' }), new Set(), dim)).toBe(false);
    expect(isWaiting(s({ agentState: 'question' }), new Set(), dim)).toBe(true);
    expect(isWaiting(s({ agentUnread: true }), new Set(), dim)).toBe(true);
  });

  it('«непросмотрено» сильнее просмотра, тишины и правила детей', () => {
    const kids = new Set(['a']);
    expect(isWaiting(s({ agentSeen: true, agentUnread: true }))).toBe(true);
    expect(isWaiting(s({ agentQuiet: true, agentUnread: true }))).toBe(true);
    expect(isWaiting(s({ agentUnread: true }), kids)).toBe(true);
    expect(isWaiting(s({ agentState: 'idle', agentSeen: true, agentUnread: true }))).toBe(true);
    expect(isWaiting(s({ agentState: 'question', agentSeen: true, agentUnread: true }))).toBe(true);
  });

  it('работа и неизвестное состояние не ждут даже с отметкой', () => {
    expect(isWaiting(s({ agentState: 'active', agentUnread: true }))).toBe(false);
    expect(isWaiting(s({ agentState: null }))).toBe(false);
  });
});

describe('waitingSessions / oldestWaiting', () => {
  it('самая давняя первая, без времени — в конце', () => {
    const list = waitingSessions([
      s({ id: 'b', label: 'beta', lastActivity: 300 }),
      s({ id: 'c', label: 'gamma', lastActivity: null }),
      s({ id: 'a', label: 'alpha', lastActivity: 200 }),
      s({ id: 'd', label: 'delta', agentSeen: true }),
    ]);
    expect(list.map((w) => w.id)).toEqual(['a', 'b', 'c']);
    expect(list[0]).toEqual({ id: 'a', label: 'alpha', at: 200 });
  });

  it('равное время — по имени', () => {
    const list = waitingSessions([s({ id: 'x', label: 'zz' }), s({ id: 'y', label: 'aa' })]);
    expect(list.map((w) => w.id)).toEqual(['y', 'x']);
  });

  it('сессия активного окна пропускается', () => {
    const list = [{ id: 'a' }, { id: 'b' }];
    expect(oldestWaiting(list, 'a')).toEqual({ id: 'b' });
    expect(oldestWaiting(list, null)).toEqual({ id: 'a' });
    expect(oldestWaiting([{ id: 'a' }], 'a')).toBeNull();
    expect(oldestWaiting(null)).toBeNull();
  });
});

describe('includeSeen: режим ответов пикера', () => {
  const none = new Set();
  const withSeen = { includeSeen: true };

  it.each([
    ['review с вариантами', { agentAsks: true }],
    ['idle после уведомления с вариантами', { agentState: 'idle', agentEvent: 'attention', agentAsks: true }],
    ['разрешение', { agentState: 'question' }],
    ['AskUserQuestion', { agentState: 'active', agentQuestionOpen: true }],
  ])('просмотренная ждёт только с флагом: %s', (_name, over) => {
    const seen = s({ ...over, agentSeen: true });
    expect(isWaiting(seen)).toBe(false);
    expect(isWaiting(seen, none, none, withSeen)).toBe(true);
  });

  it('прочие фильтры действуют и с флагом', () => {
    const one = new Set(['a']);
    const waits = (over, children = none, dimmed = none) => isWaiting(s({ agentSeen: true, ...over }), children, dimmed, withSeen);
    expect(waits({}, one)).toBe(false);
    expect(waits({}, none, one)).toBe(false);
    expect(waits({ agentState: 'idle', agentEvent: 'compact' })).toBe(false);
    expect(waits({ agentState: 'active' })).toBe(false);
    expect(waits({ open: false })).toBe(false);
  });

  // Кадр review (ADR 0004): флаг возвращает только просмотренные с вопросами,
  // иначе список проверки не пустеет и его топят тихие ходы.
  it.each([
    ['review', {}],
    ['idle после уведомления', { agentState: 'idle', agentEvent: 'attention' }],
  ])('готовая без вопросов просмотренная не ждёт и с флагом: %s', (_name, over) => {
    expect(isWaiting(s({ ...over, agentSeen: true }), none, none, withSeen)).toBe(false);
    expect(isWaiting(s(over), none, none, withSeen)).toBe(true);
  });

  it('тихая готовая без вопросов не ждёт и с флагом', () => {
    expect(isWaiting(s({ agentQuiet: true }), none, none, withSeen)).toBe(false);
    expect(isWaiting(s({ agentQuiet: true, agentAsks: true }), none, none, withSeen)).toBe(true);
  });

  it('тихий ход с просмотренным громким итогом — тоже «просмотрено»', () => {
    const quiet = s({ agentQuiet: true, agentAsks: true });
    expect(isWaiting(quiet)).toBe(false);
    expect(isWaiting(quiet, none, none, withSeen)).toBe(true);
    const rows = [s({ id: 'quiet', agentQuiet: true, agentAsks: true, lastActivity: 10 }), s({ id: 'new', lastActivity: 400 })];
    expect(waitingSessions(rows, none, none, withSeen).map((x) => x.id)).toEqual(['quiet', 'new']);
  });

  it('один список по давности: просмотренная старше непросмотренной стоит первой', () => {
    const rows = [
      s({ id: 'seen-new', agentSeen: true, agentAsks: true, lastActivity: 50 }),
      s({ id: 'new', lastActivity: 400 }),
      s({ id: 'seen-old', agentSeen: true, agentAsks: true, lastActivity: 10 }),
      s({ id: 'old', lastActivity: 300 }),
      s({ id: 'marked', agentSeen: true, agentUnread: true, lastActivity: 350 }),
    ];
    expect(waitingSessions(rows, none, none, withSeen).map((x) => x.id))
      .toEqual(['seen-old', 'seen-new', 'old', 'marked', 'new']);
    expect(waitingSessions(rows).map((x) => x.id)).toEqual(['old', 'marked', 'new']);
  });
});

describe('expandSnoozed', () => {
  it('расширяет корни snooze на потомков любой глубины и не мутирует входной Set', () => {
    const root = new Set(['h']);
    const heads = { c1: 'h', g1: 'c1', other: 'z' };
    expect([...expandSnoozed(root, heads)].sort()).toEqual(['c1', 'g1', 'h']);
    expect([...root]).toEqual(['h']);
  });

  it('закрытая гасит только себя; свой snooze живого потомка дерево под ним гасит', () => {
    const heads = { c1: 'h', g1: 'c1' };
    const closed = new Set(['h']);
    expect([...expandSnoozed(new Set(['h']), heads, closed)]).toEqual(['h']);
    expect([...expandSnoozed(new Set(['h', 'c1']), heads, closed)].sort()).toEqual(['c1', 'g1', 'h']);
    // Закрытый посередине цепочки не обрывает отложенность живой head.
    expect([...expandSnoozed(new Set(['h']), heads, new Set(['c1']))].sort()).toEqual(['c1', 'g1', 'h']);
  });

  it('не зацикливается на петлях в heads', () => {
    const heads = { a: 'b', b: 'a', self: 'self', kid: 'h', loopSnooze: 's', s: 'loopSnooze' };
    expect([...expandSnoozed(new Set(['h', 's']), heads)].sort()).toEqual(['h', 'kid', 'loopSnooze', 's']);
    expect([...expandSnoozed(new Set(), heads)]).toEqual([]);
    expect([...expandSnoozed(new Set(['h']), null)]).toEqual(['h']);
  });
});

describe('snoozed и wokenUnreadAt', () => {
  const none = new Set();

  it('snoozed убирает сессию в любом состоянии, включая question, AskUserQuestion, agentUnread и includeSeen', () => {
    const snoozed = new Set(['a']);
    for (const over of [
      {},
      { agentState: 'question' },
      { agentState: 'active', agentQuestionOpen: true },
      { agentUnread: true },
      { agentAsks: true, agentSeen: true },
      { vendor: 'codex', agentState: 'review' },
      { vendor: 'agy', agentState: 'question' },
    ]) {
      expect(isWaiting(s(over), none, none, { snoozed, includeSeen: true })).toBe(false);
    }
  });

  it.each([
    ['спокойный review (просмотренный)', { agentState: 'review', agentSeen: true }],
    ['idle после attention (просмотренный)', { agentState: 'idle', agentEvent: 'attention', agentSeen: true }],
    ['idle с choices без attention', { agentState: 'idle', agentEvent: '', agentAsks: true, agentSeen: true }],
    ['тихий review', { agentState: 'review', agentQuiet: true }],
    ['question (просмотренный)', { agentState: 'question', agentSeen: true }],
    ['AskUserQuestion (просмотренный)', { agentState: 'active', agentQuestionOpen: true, agentSeen: true }],
    ['codex review (просмотренный)', { vendor: 'codex', agentState: 'review', agentSeen: true }],
    ['agy review (просмотренный)', { vendor: 'agy', agentState: 'review', agentSeen: true }],
  ])('wokenUnreadAt возвращает %s после срока, пока focusedAt < wokenAt', (_name, over) => {
    const row = s({ ...over, focusedAt: 500 });
    expect(isWaiting(row)).toBe(false);
    expect(isWaiting(row, none, none, { wokenUnreadAt: () => 600 })).toBe(true);
    // Фокус на окне в момент или после пробуждения снимает wokenUnread.
    expect(isWaiting({ ...row, focusedAt: 600 }, none, none, { wokenUnreadAt: () => 600 })).toBe(false);
    expect(isWaiting({ ...row, focusedAt: 601 }, none, none, { wokenUnreadAt: () => 600 })).toBe(false);
  });

  it('wokenUnreadAt возвращает и погашенную (dimmed), но не работающую и не idle без attention/agentAsks', () => {
    const dim = new Set(['a']);
    const woken = { wokenUnreadAt: () => 600 };
    expect(isWaiting(s({ agentSeen: true, focusedAt: 500 }), none, dim, woken)).toBe(true);
    expect(isWaiting(s({ agentState: 'active', focusedAt: 500 }), none, none, woken)).toBe(false);
    expect(isWaiting(s({ agentState: 'idle', agentEvent: 'compact', focusedAt: 500 }), none, none, woken)).toBe(false);
  });

  it('waitingSessions передаёт snoozed и wokenUnreadAt (в т.ч. для Codex и agy)', () => {
    const rows = [
      s({ id: 'snoozed-q', vendor: 'claude', agentState: 'question', lastActivity: 10 }),
      s({ id: 'woken-codex', vendor: 'codex', agentState: 'review', agentSeen: true, focusedAt: 100, lastActivity: 20 }),
      s({ id: 'seen-agy', vendor: 'agy', agentState: 'review', agentSeen: true, focusedAt: 100, lastActivity: 30 }),
    ];
    const list = waitingSessions(rows, none, none, {
      snoozed: new Set(['snoozed-q']),
      wokenUnreadAt: (id) => (id === 'woken-codex' ? 200 : 0),
    });
    expect(list.map((w) => w.id)).toEqual(['woken-codex']);
  });
});
