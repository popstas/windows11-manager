import { describe, it, expect, vi } from 'vitest';
import { monitorNumberForBounds, ancestorsOf, buildSessionList, agentIds, shareSessions } from './view-helpers.js';
import { normalizeProgress, settleStale, withVendorAgents } from './progress-helpers.js';

const mons = [
  {},
  { bounds: { x: 0, y: 0, width: 1000, height: 1000 } },
  { bounds: { x: 1000, y: 0, width: 1000, height: 1000 } },
];

describe('monitorNumberForBounds', () => {
  it('picks the monitor under the centre of the window', () => {
    expect(monitorNumberForBounds(mons, { x: 100, y: 100, width: 200, height: 200 })).toBe(1);
    expect(monitorNumberForBounds(mons, { x: 1100, y: 100, width: 200, height: 200 })).toBe(2);
  });

  it('uses the centre, not the corner, for a window across the seam', () => {
    // Corner sits on monitor 1, but most of the window is on monitor 2.
    expect(monitorNumberForBounds(mons, { x: 900, y: 0, width: 400, height: 100 })).toBe(2);
  });

  it('returns null for a window left over from a disconnected display', () => {
    expect(monitorNumberForBounds(mons, { x: -3000, y: -3000, width: 100, height: 100 })).toBe(null);
  });

  it('returns null when bounds are missing', () => {
    expect(monitorNumberForBounds(mons, null)).toBe(null);
  });
});

describe('buildSessionList', () => {
  const slots = {
    a1: { titles: ['ccfzf'], cwd: '/p/ccfzf', bounds: { x: 10, y: 10, width: 100, height: 100 }, desktop: 2 },
    b2: { titles: ['gone'], cwd: '/p/gone', bounds: { x: -5000, y: 0, width: 100, height: 100 } },
  };

  it('marks open sessions and carries their window handle', () => {
    const list = buildSessionList({ slots, openMap: new Map([['a1', 777]]), mons });
    const a1 = list.find(s => s.id === 'a1');
    expect(a1.open).toBe(true);
    expect(a1.windowId).toBe(777);
    expect(a1.monitor).toBe(1);
    expect(a1.monitorBounds).toEqual(mons[1].bounds);
    expect(a1.title).toBe('ccfzf');
    expect(a1.cwd).toBe('/p/ccfzf');
    expect(a1.desktop).toBe(2);
    expect(a1.focusedAt).toBe(0);
  });

  it('minimized — из набора живых окон, только у открытой; bounds слота не решают', () => {
    const list = buildSessionList({
      slots, openMap: new Map([['a1', 777]]), mons, minimized: new Set(['a1', 'b2']),
    });
    expect(list.find(s => s.id === 'a1').minimized).toBe(true);
    // b2 закрыта: свёрнутой она быть не может, даже если id в наборе.
    expect(list.find(s => s.id === 'b2').minimized).toBe(false);
    const plain = buildSessionList({ slots, openMap: new Map([['a1', 777]]), mons });
    expect(plain.find(s => s.id === 'a1').minimized).toBe(false);
  });

  it('carries focusedAt from the slot', () => {
    const withFocus = {
      ...slots,
      a1: { ...slots.a1, focusedAt: 1700000000 },
    };
    const list = buildSessionList({ slots: withFocus, openMap: new Map([['a1', 777]]), mons });
    expect(list.find(s => s.id === 'a1').focusedAt).toBe(1700000000);
  });

  it('marks a session with no window as closed and its desktop as unknown', () => {
    const list = buildSessionList({ slots, openMap: new Map(), mons });
    const b2 = list.find(s => s.id === 'b2');
    expect(b2.open).toBe(false);
    expect(b2.windowId).toBe(null);
    expect(b2.desktop).toBe(null);
    expect(b2.monitor).toBe(null);
    expect(b2.monitorBounds).toBe(null);
  });

  it('carries money and context through from the hook record', () => {
    const progress = { a1: { state: 'active', updated: 5, costUsd: 12, contextPct: 47 } };
    const list = buildSessionList({ slots, openMap: new Map([['a1', 777]]), mons, progress });
    const a1 = list.find(s => s.id === 'a1');
    expect(a1.agentCostUsd).toBe(12);
    expect(a1.agentContextPct).toBe(47);
    expect(a1.agentContextTokens).toBe(0);
    expect(a1.agentCompactPct).toBe(0);
    const withTokens = buildSessionList({
      slots, openMap: new Map([['a1', 777]]), mons,
      progress: { a1: { state: 'active', updated: 5, contextPct: 24, contextTokens: 243000, compactPct: 61 } },
    }).find(s => s.id === 'a1');
    expect(withTokens).toMatchObject({ agentContextTokens: 243000, agentCompactPct: 61 });
    // Сессия без перехватчика статуслайна: ноль, а не undefined — читателю
    // ниже по цепочке отличать «не знаем» приходится по нему.
    const b2 = list.find(s => s.id === 'b2');
    expect(b2.agentCostUsd).toBe(0);
    expect(b2.agentContextPct).toBe(0);
  });

  it('carries the start of the current turn through from the hook record', () => {
    // Отдельно от agentStarted: тот про всю сессию, а спрашивают про ход.
    const progress = { a1: { state: 'active', updated: 5, turnAt: 3 } };
    const list = buildSessionList({ slots, openMap: new Map([['a1', 777]]), mons, progress });
    expect(list.find(s => s.id === 'a1').agentTurnAt).toBe(3);
    expect(list.find(s => s.id === 'b2').agentTurnAt).toBe(0);
  });

  it('carries the last user prompt through from the hook record', () => {
    const progress = {
      a1: { state: 'review', updated: 5, prompt: 'добавь тесты', summary: 'Готово.' },
    };
    const list = buildSessionList({ slots, openMap: new Map([['a1', 777]]), mons, progress });
    const a1 = list.find(s => s.id === 'a1');
    expect(a1.agentPrompt).toBe('добавь тесты');
    expect(a1.agentSummary).toBe('Готово.');
    expect(list.find(s => s.id === 'b2').agentPrompt).toBe('');
  });

  it('describes a session by its summary, and by the last one while it works', () => {
    const progress = {
      a1: { state: 'review', updated: 5, summary: 'Готово.', lastSummary: 'Чинил тесты' },
      b2: { state: 'active', updated: 5, summary: '', lastSummary: 'Готовлю бриф' },
    };
    const list = buildSessionList({ slots, openMap: new Map([['a1', 777]]), mons, progress });
    expect(list.find(s => s.id === 'a1').agentDescription).toBe('Готово.');
    expect(list.find(s => s.id === 'b2').agentDescription).toBe('Готовлю бриф');
  });

  it('leaves the description empty when the hook has not fired', () => {
    const list = buildSessionList({ slots, openMap: new Map(), mons });
    expect(list.find(s => s.id === 'a1').agentDescription).toBe('');
  });

  it('carries session start time from meta', () => {
    const meta = { a1: { started: 1785613874 } };
    const list = buildSessionList({ slots, openMap: new Map([['a1', 777]]), mons, meta });
    expect(list.find(s => s.id === 'a1').agentStarted).toBe(1785613874);
    expect(list.find(s => s.id === 'b2').agentStarted).toBe(0);
  });

  it('returns an empty list when there are no slots', () => {
    expect(buildSessionList({ slots: undefined, openMap: new Map(), mons })).toEqual([]);
  });
});

describe('признаки тихого хода в списке сессий', () => {
  const flags = (slot, progress) => {
    const [r] = buildSessionList({
      slots: { a: { titles: ['x'], ...slot } }, openMap: new Map(), mons: [], progress: { a: progress },
    });
    return [r.agentQuiet, r.agentUnread, r.agentLoudUnseen];
  };

  it('те же, что у кнопки на панели задач: quiet, «непросмотрено» и непросмотренный итог', () => {
    expect(flags({ focusedAt: 100 }, { state: 'review', updated: 200, quiet: true, loudAt: 90 })).toEqual([true, false, false]);
    expect(flags({ focusedAt: 100, unreadAt: 150 }, { state: 'review', updated: 200, quiet: true, loudAt: 110 }))
      .toEqual([true, true, true]);
  });

  it('без записи агента и без отметок — всё false', () => {
    expect(flags({}, undefined)).toEqual([false, false, false]);
  });
});

describe('background agents in the session list', () => {
  const slots = { parent: { titles: ['shared'], cwd: '/p', bounds: null, lastSeen: 10 } };
  const agents = { parent: [{ id: 'child', title: 'shared', live: true }] };
  const row = ({ progress }) => buildSessionList({
    slots, openMap: new Map(), mons, progress, agents,
  })[0];

  it('shows the background agent as the state of its parent row', () => {
    // Сессия ушла в фон: интерактивный процесс погас на 100, форк работает и
    // пишет на 900. Строка остаётся родительской — окно и слот его.
    const r = row({ progress: {
      parent: { state: 'active', updated: 100, lastSummary: 'ушёл в фон' },
      child: { state: 'question', updated: 900, summary: 'спрашиваю разрешение', costUsd: 7 },
    } });
    expect(r.id).toBe('parent');
    expect(r.agentState).toBe('question');
    expect(r.agentDescription).toBe('спрашиваю разрешение');
    expect(r.agentCostUsd).toBe(7);
    expect(r.lastActivity).toBe(900);
    expect(r.agentBackground).toBe(true);
    expect(r.agentSessionId).toBe('child');
  });

  it('gives the session itself back the row once it outruns the agent', () => {
    const r = row({ progress: {
      parent: { state: 'active', updated: 900, summary: 'вернулся' },
      child: { state: 'idle', updated: 100, summary: 'старое' },
    } });
    expect(r.agentDescription).toBe('вернулся');
    expect(r.agentBackground).toBe(false);
    expect(r.agentSessionId).toBe('parent');
  });

  it('ignores an agent that has written nothing yet', () => {
    const r = row({ progress: { parent: { state: 'idle', updated: 100, summary: 'своё' } } });
    expect(r.agentDescription).toBe('своё');
    expect(r.agentBackground).toBe(false);
  });

  it('speaks for a session that left no state of its own', () => {
    const r = row({ progress: { child: { state: 'active', updated: 900, lastSummary: 'работаю' } } });
    expect(r.agentState).toBe('active');
    expect(r.agentDescription).toBe('работаю');
    expect(r.agentBackground).toBe(true);
  });
});

describe('ancestorsOf', () => {
  it('поднимается на любую глубину, сама сессия в предки не попадает', () => {
    expect([...ancestorsOf(['exec'], { exec: 'coord', coord: 'head' })].sort()).toEqual(['coord', 'head']);
    expect(ancestorsOf(['head'], { exec: 'head' }).size).toBe(0);
    expect(ancestorsOf([], { exec: 'head' }).size).toBe(0);
  });

  it('две работающие в одной ветке: нижняя отмечает и ту, с которой обход уже начинали', () => {
    expect([...ancestorsOf(['coord', 'exec'], { exec: 'coord', coord: 'head' })].sort()).toEqual(['coord', 'head']);
  });

  it('цикл в записях обход не вешает', () => {
    expect([...ancestorsOf(['a'], { a: 'b', b: 'c', c: 'a' })].sort()).toEqual(['b', 'c']);
    expect([...ancestorsOf(['x'], { x: 'b', b: 'c', c: 'b' })].sort()).toEqual(['b', 'c']);
  });
});

describe('работа потомков в списке сессий', () => {
  const HEADS = { exec: 'coord', coord: 'head' };
  const UPDATED = 1000;
  const record = (over = {}) => normalizeProgress({ state: 'idle', event: 'attention', updated: UPDATED, ...over });
  const working = (over = {}) => record({ state: 'active', event: 'tool-done', ...over });
  const rowsWith = ({
    exec = working(), open = ['head', 'coord', 'exec'], slots = ['head', 'coord', 'exec'], agent = null, heads = HEADS,
  } = {}) => buildSessionList({
    slots: Object.fromEntries(slots.map((id) => [id, { titles: [id] }])),
    openMap: new Map(open.map((id, i) => [id, i + 1])),
    mons: [],
    progress: { head: record(), coord: record(), exec, ...(agent && { 'exec-bg': agent }) },
    agents: agent ? { exec: [{ id: 'exec-bg' }] } : {},
    // null — параметр не передаётся вовсе.
    ...(heads && { heads }),
  });
  const waiting = (opts) => rowsWith(opts).filter((r) => r.agentChildrenActive === true).map((r) => r.id).sort();

  it('работающий исполнитель отмечает и родителя, и деда', () => {
    expect(waiting()).toEqual(['coord', 'head']);
  });

  it('промежуточная сессия закрыта или без слота — цепочка не рвётся', () => {
    expect(waiting({ open: ['head', 'exec'] })).toEqual(['coord', 'head']);
    expect(waiting({ open: ['head', 'exec'], slots: ['head', 'exec'] })).toEqual(['head']);
  });

  it('окно исполнителя закрыто — он не работает', () => {
    expect(waiting({ open: ['head', 'coord'] })).toEqual([]);
  });

  it('исполнитель с открытым вопросом ждёт человека, а не работает', () => {
    expect(waiting({ exec: working({ question: 'Какой вариант?' }) })).toEqual([]);
  });

  it('question, review и idle — не работа', () => {
    for (const state of ['question', 'review', 'idle']) {
      expect(waiting({ exec: record({ state }) }), state).toEqual([]);
    }
  });

  it('состояние берётся после settleStale: 1800 с молчания — работа, 1801 — уже нет', () => {
    expect(waiting({ exec: settleStale(working(), UPDATED + 1800) })).toEqual(['coord', 'head']);
    expect(waiting({ exec: settleStale(working(), UPDATED + 1801) })).toEqual([]);
  });

  it('работает фоновый агент исполнителя — работает и исполнитель', () => {
    const exec = record({ state: 'review', event: 'stop' });
    const agent = { updated: UPDATED + 10 };
    expect(waiting({ exec, agent: working(agent) })).toEqual(['coord', 'head']);
    expect(waiting({ exec, agent: working({ ...agent, question: 'Какой вариант?' }) })).toEqual([]);
  });

  it('дерева нет (дамп старого ccfzf) — у всех строк false', () => {
    expect(rowsWith({ heads: null }).map((r) => r.agentChildrenActive)).toEqual([false, false, false]);
  });

  it('projectCwd берётся из owners, без записи — null', () => {
    const rows = buildSessionList({
      slots: { a: { titles: ['a'], cwd: '/p/x.wt' }, b: { titles: ['b'], cwd: '/p/y' } },
      openMap: new Map(), mons: [], owners: { a: '/p/x' },
    });
    expect(Object.fromEntries(rows.map((r) => [r.id, r.projectCwd]))).toEqual({ a: '/p/x', b: null });
    expect(buildSessionList({ slots: { a: { titles: ['a'] } }, openMap: new Map(), mons: [] })[0].projectCwd).toBe(null);
  });

  it('leaf и agentModelFamily: сырые поля из дампа и state.json, без записи — false и пусто', () => {
    const rows = buildSessionList({
      slots: { a: { titles: ['a'] }, b: { titles: ['b'] } },
      openMap: new Map([['a', 1], ['b', 2]]), mons: [],
      progress: { a: normalizeProgress({ state: 'idle', updated: 1, modelFamily: 'sonnet' }) },
      leaves: { a: true, b: false },
    });
    expect(rows.map((r) => [r.id, r.leaf, r.agentModelFamily])).toEqual([['a', true, 'sonnet'], ['b', false, '']]);
    const bare = buildSessionList({ slots: { a: { titles: ['a'] } }, openMap: new Map(), mons: [] })[0];
    expect([bare.leaf, bare.agentModelFamily]).toEqual([false, '']);
  });

  it('headId берётся из heads, без записи — null', () => {
    const byId = Object.fromEntries(rowsWith().map((r) => [r.id, r.headId]));
    expect(byId).toEqual({ head: null, coord: 'head', exec: 'coord' });
    expect(rowsWith({ heads: null }).map((r) => r.headId)).toEqual([null, null, null]);
  });
});

describe('открытый вопрос в списке сессий', () => {
  const asking = { state: 'active', event: 'tool-start', updated: 100, question: 'Какой вариант?' };
  const row = (progress, agents = {}) => buildSessionList({
    slots: { a: { titles: ['x'] } }, openMap: new Map([['a', 1]]), mons: [], agents,
    progress: Object.fromEntries(Object.entries(progress).map(([id, p]) => [id, normalizeProgress(p)])),
  })[0];

  it('только признак, без текста вопроса', () => {
    expect(row({ a: asking }).agentQuestionOpen).toBe(true);
    expect(JSON.stringify(row({ a: asking }))).not.toContain(asking.question);
    expect(row({ a: { ...asking, question: '' } }).agentQuestionOpen).toBe(false);
    expect(row({}).agentQuestionOpen).toBe(false);
  });

  it('берётся у того же агента, что и agentState', () => {
    const agents = { a: [{ id: 'bg' }] };
    const plain = { ...asking, question: '', updated: 200 };
    expect(row({ a: asking, bg: plain }, agents)).toMatchObject({ agentSessionId: 'bg', agentQuestionOpen: false });
    expect(row({ a: { ...plain, updated: 50 }, bg: asking }, agents))
      .toMatchObject({ agentSessionId: 'bg', agentQuestionOpen: true });
  });
});

describe('buildSessionList with a PR', () => {
  it('passes the branch and the pull request url through to the row', () => {
    const [row] = buildSessionList({
      slots: { a: { titles: ['x'], bounds: { x: 0, y: 0, width: 10, height: 10 } } },
      openMap: new Map(),
      mons: [],
      progress: {
        a: {
          state: 'idle', updated: 5,
          branch: 'feat/x', pr_url: 'https://github.com/popstas/ccfzf/pull/3',
        },
      },
    });
    expect(row.branch).toBe('feat/x');
    expect(row.pr_url).toBe('https://github.com/popstas/ccfzf/pull/3');
  });

  it('gives empty strings when the hook knows no branch', () => {
    const [row] = buildSessionList({
      slots: { a: { titles: ['x'], bounds: { x: 0, y: 0, width: 10, height: 10 } } },
      openMap: new Map(),
      mons: [],
      progress: { a: { state: 'idle', updated: 5 } },
    });
    expect(row.branch).toBe('');
    expect(row.pr_url).toBe('');
  });
});

describe('agentIds', () => {
  const agents = { a: [{ id: 'a-bg' }], c: [{ id: 'c-bg' }] };

  it('без списка открытых — все слоты и их фоновые агенты', () => {
    expect(agentIds({ slotIds: ['a', 'b', 'c'], agents })).toEqual(['a', 'b', 'c', 'a-bg', 'c-bg']);
  });

  it('со списком открытых — только открытые и агенты открытых', () => {
    // Слотов на машине копятся сотни, и каждый id — это stat по сети на V:;
    // экспорту в HA нужны только открытые, и закрытая `c` со своим агентом
    // читаться не должна.
    expect(agentIds({ slotIds: ['a', 'b', 'c'], agents, openIds: new Set(['a', 'b']) }))
      .toEqual(['a', 'b', 'a-bg']);
  });

  it('id без слота в списке открытых не появляется', () => {
    expect(agentIds({ slotIds: ['a'], agents, openIds: new Set(['a', 'zzz']) })).toEqual(['a', 'a-bg']);
  });

  it('повторы схлопываются', () => {
    expect(agentIds({ slotIds: ['a', 'a-bg'], agents })).toEqual(['a', 'a-bg']);
  });
});

describe('buildSessionList: codex', () => {
  const slots = {
    c1: { titles: ['ccfzf'], cwd: '/p/ccfzf' },
    x1: { titles: ['bus-smoke-codex'], cwd: '/p/ccfzf' },
  };
  const NOW = 1_800_000_000;
  const vendors = { x1: { vendor: 'codex', agent: { state: 'review', summary: 'Готово', turnAt: NOW - 100, contextPct: 31, updated: NOW - 10 } } };

  it('строка codex несёт vendor, у Claude ключа нет и строка та же, что без vendors', () => {
    const openMap = new Map([['c1', 1], ['x1', 2]]);
    const progress = { c1: normalizeProgress({ state: 'active', updated: NOW, summary: '' }) };
    const before = buildSessionList({ slots, openMap, mons, progress });
    const after = buildSessionList({ slots, openMap, mons, progress, vendors });
    const c1 = after.find(s => s.id === 'c1');
    expect('vendor' in c1).toBe(false);
    expect(c1).toEqual(before.find(s => s.id === 'c1'));
    expect(after.find(s => s.id === 'x1').vendor).toBe('codex');
  });

  it('состояние codex из дампа даёт те же поля, что запись хука', () => {
    const openMap = new Map([['x1', 2]]);
    const progress = withVendorAgents({}, ['x1'], vendors, NOW);
    const x1 = buildSessionList({ slots, openMap, mons, progress, vendors }).find(s => s.id === 'x1');
    expect(x1).toMatchObject({
      agentState: 'review', agentDescription: 'Готово', agentContextPct: 31, agentTurnAt: NOW - 100,
      lastActivity: NOW - 10, agentSeen: false,
    });
  });
});

describe('buildSessionList: метка кеша', () => {
  const slots = { parent: { titles: ['shared'], cwd: '/p', bounds: null, lastSeen: 10 } };
  const agents = { parent: [{ id: 'child', title: 'shared', live: true }] };
  const row = (over) => buildSessionList({ slots, openMap: new Map(), mons, agents, ...over })[0];

  it('метка и состояние — самой сессии, не фонового агента', () => {
    const r = row({
      cacheAts: { parent: 1000, child: 5000 },
      progress: { parent: { state: 'review', updated: 1000 }, child: { state: 'active', updated: 9000 } },
    });
    expect(r.agentBackground).toBe(true);
    expect(r.cacheAt).toBe(1000);
    expect(r.cacheOwn).toEqual({ agentState: 'review', agentUpdated: 1000 });
  });

  it('метка только у ребёнка — у строки её нет', () => {
    const r = row({ cacheAts: { child: 5000 }, progress: { child: { state: 'review', updated: 5000 } } });
    expect(r).not.toHaveProperty('cacheAt');
    expect(r).not.toHaveProperty('cacheOwn');
  });

  it('увиденный новый ход держится в cacheSpent между сборками', () => {
    const cacheSpent = new Map();
    const at = (state) => row({ cacheAts: { parent: 1000 }, cacheSpent, progress: { parent: { state, updated: 2000 } } });
    expect(at('active')).not.toHaveProperty('cacheAt');
    expect(at('idle')).not.toHaveProperty('cacheAt');
  });
});

describe('shareSessions', () => {
  const make = (result = () => ({ ok: true, sessions: [] })) => {
    let at = 0;
    const read = vi.fn(result);
    const shared = shareSessions(read, { now: () => at });
    return { read, shared, pass: (ms) => { at += ms; } };
  };

  it('одинаковые параметры в пределах секунды — одно чтение', () => {
    const { read, shared, pass } = make();
    const first = shared({ openOnly: true });
    pass(999);
    expect(shared({ openOnly: true })).toBe(first);
    expect(read).toHaveBeenCalledTimes(1);
  });

  it('другие параметры и прошедшая секунда читают снова', () => {
    const { read, shared, pass } = make();
    shared({ openOnly: true });
    shared({ openOnly: false });
    pass(1000);
    shared({ openOnly: true });
    expect(read).toHaveBeenCalledTimes(3);
  });

  it('oneOff читает мимо и сбрасывает готовое: после нажатия старого списка нет', () => {
    const { read, shared } = make();
    shared({ openOnly: true });
    shared({ openOnly: true, oneOff: true });
    shared({ openOnly: true, oneOff: true });
    shared({ openOnly: true });
    expect(read).toHaveBeenCalledTimes(4);
    expect(read).toHaveBeenNthCalledWith(2, { openOnly: true, oneOff: true });
  });

  it('отказ не запоминается', () => {
    const { read, shared } = make(() => ({ ok: false, reason: 'x' }));
    shared({ openOnly: true });
    expect(shared({ openOnly: true })).toEqual({ ok: false, reason: 'x' });
    expect(read).toHaveBeenCalledTimes(2);
  });
});
