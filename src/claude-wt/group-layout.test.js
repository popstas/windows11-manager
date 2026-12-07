import { describe, it, expect, vi } from 'vitest';

vi.mock('./view.js', () => ({ claudeWtSessions: vi.fn() }));
vi.mock('../windows.js', () => ({ getWindowById: vi.fn(), getActiveWindowId: vi.fn(), focusWindowById: vi.fn() }));
vi.mock('../placement.js', () => ({ placeWindow: vi.fn() }));
vi.mock('../virtual-desktop.js', () => ({ virtualDesktop: {} }));
vi.mock('./index.js', () => ({ getClaudeWtConfig: vi.fn() }));
vi.mock('./head-zones.js', () => ({ resolveHeadLayout: vi.fn() }));

const { arrangeGroup } = await import('./group-layout.js');

// Числа с popstas-nb, нумерация кода: 1 ноутбук, 2 вертикальный, 3 правый.
const R = {
  '1:3': { x: -8, y: 0, width: 916, height: 1208 },
  '1:4': { x: 892, y: 0, width: 838, height: 1208 },
  '3:1': { x: 2036, y: 0, width: 1096, height: 1168 },
  '3:4': { x: 2752, y: 0, width: 1096, height: 1168 },
};
const LAYOUT = {
  monitors: [
    { monitor: 1, rect: { x: 0, y: 0, width: 1722, height: 1200 } },
    { monitor: 2, rect: { x: -1080, y: -534, width: 1080, height: 1880 } },
    { monitor: 3, rect: { x: 1920, y: 0, width: 1920, height: 1160 } },
  ],
  zones: Object.entries(R).map(([k, rect]) => {
    const [monitor, position] = k.split(':').map(Number);
    return { monitor, position, rect };
  }),
};
const HZ = { 1: [3, 4], 3: [1, 4] };
const third = (z, i) => {
  const h = Math.floor(z.height / 3);
  return { x: z.x, y: z.y + i * h, width: z.width, height: i === 2 ? z.height - 2 * h : h };
};
const win = (id, bounds) => {
  const w = { id, bounds, getBounds: () => w.bounds, bringToTop: vi.fn() };
  return w;
};

/** head h на стол 1, дети c0..cN, чужая сессия x. */
function harness({ headBounds = R['3:4'], kids = 4, kidOverrides = {}, current = 1, active = 1, headZones = HZ } = {}) {
  const windows = new Map([[1, win(1, headBounds)], [90, win(90, { x: 100, y: 100, width: 500, height: 400 })]]);
  const sessions = [
    { id: 'h', title: 'head-session', open: true, windowId: 1, desktop: 1 },
    { id: 'x', title: 'чужая', open: true, windowId: 90, desktop: 1 },
  ];
  for (let i = 0; i < kids; i += 1) {
    const o = kidOverrides[i] ?? {};
    const id = 10 + i;
    windows.set(id, win(id, o.bounds ?? { x: 50 * i, y: 50, width: 600, height: 400 }));
    sessions.push({ id: `c${i}`, title: `c${i}`, open: o.closed ? false : true, windowId: id, desktop: o.desktop ?? 1 });
  }
  const placed = [];
  const deps = {
    cfg: () => ({ headZones, headZonesProblems: [] }),
    layout: () => LAYOUT,
    sessions: () => ({ ok: true, sessions }),
    getWindow: id => windows.get(id),
    activeId: () => active,
    desktopOf: async () => current - 1,
    place: vi.fn(async ({ w, rule }) => { placed.push({ id: w.id, ...rule }); w.bounds = rule.pos; return { changes: [{ name: 'bounds' }] }; }),
    focus: vi.fn(() => true),
  };
  const log = vi.fn();
  const group = ['h', ...Array.from({ length: kids }, (_, i) => `c${i}`)];
  return { deps, placed, log, windows, group };
}

describe('arrangeGroup', () => {
  it('4 ребёнка — head в 3:1, дети в 3:4, четвёртый на месте первого', async () => {
    const h = harness();
    // Выбран head: монитор раскладки — монитор его окна (дети фикстуры стоят на мониторе 1).
    const res = await arrangeGroup({ groups: [h.group], selected: 'h', log: h.log }, h.deps);
    expect(res).toEqual({ ok: true, placed: 5 });
    const Z = R['3:4'];
    expect(h.placed).toEqual([
      { id: 1, pos: R['3:1'] },
      { id: 10, pos: third(Z, 0) },
      { id: 11, pos: third(Z, 1) },
      { id: 12, pos: third(Z, 2) },
      { id: 13, pos: third(Z, 0) },
    ]);
    expect(h.log).toHaveBeenCalledWith('claude-place group: head head-session, детей 4 из 4');
  });

  // nb 06.12.2026: между детьми стопки — полосы обоев по 8 px, нижняя рамка
  // окна невидима. overlap зоны стопки должен доехать до деления.
  it('overlap второй зоны — дети встают видимыми частями встык', async () => {
    const h = harness({ kids: 3 });
    const zones = LAYOUT.zones.map(z => ({ ...z, overlap: 8 }));
    h.deps.layout = () => ({ ...LAYOUT, zones });
    await arrangeGroup({ groups: [h.group], selected: 'h', log: h.log }, h.deps);
    const kids = h.placed.filter(p => p.id >= 10).map(p => p.pos);
    expect(kids[0].y + kids[0].height - 8).toBe(kids[1].y);
    expect(kids[1].y + kids[1].height - 8).toBe(kids[2].y);
    expect(kids[2].y + kids[2].height).toBe(R['3:4'].y + R['3:4'].height);
  });

  it('selected важнее активного окна', async () => {
    const h = harness({ kids: 1, active: 10 });
    const other = ['x', 'c0'];
    await arrangeGroup({ groups: [other, h.group], selected: 'h', log: h.log }, h.deps);
    expect(h.placed[0].id).toBe(1);
  });

  it('без selected — группа активного окна', async () => {
    const h = harness({ kids: 1, active: 10 });
    await arrangeGroup({ groups: [['x', 'zz'], h.group], selected: null, log: h.log }, h.deps);
    expect(h.placed[0].id).toBe(1);
  });

  it('ни selected, ни активное окно не в группах — отказ без движения', async () => {
    const h = harness({ active: 90 });
    const res = await arrangeGroup({ groups: [h.group], selected: null, log: h.log }, h.deps);
    expect(res.ok).toBe(false);
    expect(h.placed).toEqual([]);
  });

  it('head на мониторе вне headZones — наименьший монитор и warn', async () => {
    const h = harness({ kids: 1, headBounds: { x: -1000, y: 0, width: 500, height: 500 } });
    await arrangeGroup({ groups: [h.group], selected: 'h', log: h.log }, h.deps);
    expect(h.placed).toEqual([{ id: 1, pos: R['1:3'] }, { id: 10, pos: R['1:4'] }]);
    expect(h.log).toHaveBeenCalledWith(expect.stringContaining('монитор'), 'warn');
  });

  it('свёрнутый ребёнок пропущен, остальные плотно', async () => {
    const h = harness({ kids: 3, kidOverrides: { 1: { bounds: { x: -32000, y: -32000, width: 160, height: 28 } } } });
    const res = await arrangeGroup({ groups: [h.group], selected: 'h', log: h.log }, h.deps);
    expect(h.placed.map(p => p.id)).toEqual([1, 10, 12]);
    expect(h.placed[2].pos).toEqual({ x: 2752, y: 584, width: 1096, height: 584 });
    expect(res.placed).toBe(3);
    expect(h.log).toHaveBeenCalledWith('claude-place group: head head-session, детей 2 из 3');
  });

  it('ребёнок с другого стола уезжает на стол head', async () => {
    const h = harness({ kids: 2, kidOverrides: { 1: { desktop: 2 } } });
    await arrangeGroup({ groups: [h.group], selected: 'h', log: h.log }, h.deps);
    expect(h.placed[1]).not.toHaveProperty('desktop');
    expect(h.placed[2].desktop).toBe(1);
  });

  it('на столе head — подъём и фокус', async () => {
    const h = harness({ kids: 1 });
    await arrangeGroup({ groups: [h.group], selected: 'h', log: h.log }, h.deps);
    expect(h.windows.get(1).bringToTop).toHaveBeenCalled();
    expect(h.deps.focus).toHaveBeenCalledWith(1);
  });

  it('чужой стол — без подъёма и фокуса', async () => {
    const h = harness({ kids: 1, current: 2, active: 90 });
    await arrangeGroup({ groups: [h.group], selected: 'h', log: h.log }, h.deps);
    expect(h.placed).toHaveLength(2);
    expect(h.windows.get(1).bringToTop).not.toHaveBeenCalled();
    expect(h.deps.focus).not.toHaveBeenCalled();
  });

  // Ревью: текущий стол читался после переносов — активный ребёнок уже уехал
  // на стол head, и подъём утаскивал человека туда же.
  it('активный ребёнок на другом столе — стол читается до переносов, подъёма нет', async () => {
    const h = harness({ kids: 2, kidOverrides: { 0: { desktop: 2 } }, active: 10 });
    const desk = new Map([[1, 1], [10, 2], [11, 1], [90, 1]]);
    h.deps.desktopOf = async id => desk.get(id) - 1;
    const place = h.deps.place;
    h.deps.place = vi.fn(async (opts) => {
      if (opts.rule.desktop) desk.set(opts.w.id, opts.rule.desktop);
      return place(opts);
    });
    await arrangeGroup({ groups: [h.group], selected: 'h', log: h.log }, h.deps);
    expect(h.placed.find(p => p.id === 10).desktop).toBe(1);
    expect(h.windows.get(1).bringToTop).not.toHaveBeenCalled();
    expect(h.deps.focus).not.toHaveBeenCalled();
  });

  it('текущий стол неизвестен — без подъёма и фокуса', async () => {
    const h = harness({ kids: 1 });
    h.deps.desktopOf = async () => undefined;
    await arrangeGroup({ groups: [h.group], selected: 'h', log: h.log }, h.deps);
    expect(h.placed).toHaveLength(2);
    expect(h.windows.get(1).bringToTop).not.toHaveBeenCalled();
    expect(h.deps.focus).not.toHaveBeenCalled();
  });

  // deck (Стас 12.11): дети во второй зоне целиком, выбранный ребёнок сверху.
  describe('deck', () => {
    function deckHarness(opts) {
      const h = harness(opts);
      h.deps.cfg = () => ({ headZones: HZ, headZonesProblems: [], childPlacement: 'deck' });
      const raised = [];
      for (const w of h.windows.values()) w.bringToTop = vi.fn(() => raised.push(w.id));
      return { ...h, raised };
    }

    it('дети во второй зоне целиком', async () => {
      const h = deckHarness();
      await arrangeGroup({ groups: [h.group], selected: 'h', log: h.log }, h.deps);
      expect(h.placed).toEqual([
        { id: 1, pos: R['3:1'] },
        ...[10, 11, 12, 13].map(id => ({ id, pos: R['3:4'] })),
      ]);
    });

    it('выбранный ребёнок поднят последним, остальные дети не поднимаются', async () => {
      const h = deckHarness();
      await arrangeGroup({ groups: [h.group], selected: 'c1', log: h.log }, h.deps);
      expect(h.raised).toEqual([1, 11]);
      expect(h.deps.focus).toHaveBeenCalledWith(11);
    });

    // Ревью 12.11: по хоткею пикер скрыт, selected — null. Фокус обязан
    // остаться у ребёнка, в котором человек работал, а не уйти к head.
    it('selected null, активен ребёнок — он сверху и с фокусом', async () => {
      const h = deckHarness({ active: 12 });
      await arrangeGroup({ groups: [h.group], selected: null, log: h.log }, h.deps);
      expect(h.raised).toEqual([1, 12]);
      expect(h.deps.focus).toHaveBeenCalledWith(12);
    });

    it('выбран head — дети не поднимаются', async () => {
      const h = deckHarness();
      await arrangeGroup({ groups: [h.group], selected: 'h', log: h.log }, h.deps);
      expect(h.raised).toEqual([1]);
    });
  });

  it('пустые groups — отказ без единого placeWindow', async () => {
    const h = harness();
    const res = await arrangeGroup({ groups: [], selected: null, log: h.log }, h.deps);
    expect(res).toEqual({ ok: false, reason: 'группы не переданы' });
    expect(h.deps.place).not.toHaveBeenCalled();
  });

  it('окна вне группы не двигаются', async () => {
    const h = harness({ kids: 2 });
    await arrangeGroup({ groups: [h.group], selected: 'h', log: h.log }, h.deps);
    expect(h.placed.some(p => p.id === 90)).toBe(false);
  });

  // Причину отказа команда пишет сама, с префиксом `claude-place group:` —
  // свой префикс в причине давал бы его в журнале дважды (поймано на nb).
  it('причины отказа без префикса claude-place', async () => {
    const h = harness({ active: 90 });
    const reasons = [
      (await arrangeGroup({ groups: [h.group], selected: null, log: h.log }, h.deps)).reason,
      (await arrangeGroup({ groups: [['nope', 'c0']], selected: 'nope', log: h.log }, h.deps)).reason,
    ];
    h.deps.layout = () => null;
    reasons.push((await arrangeGroup({ groups: [h.group], selected: 'h', log: h.log }, h.deps)).reason);
    expect(reasons.every(r => typeof r === 'string' && !r.startsWith('claude-place'))).toBe(true);
  });

  it('свёрнутый head — отказ', async () => {
    const h = harness({ headBounds: { x: -32000, y: -32000, width: 160, height: 28 } });
    const res = await arrangeGroup({ groups: [h.group], selected: 'h', log: h.log }, h.deps);
    expect(res.ok).toBe(false);
    expect(h.placed).toEqual([]);
  });

  it('основные зоны не разрешились — отказ', async () => {
    const h = harness();
    h.deps.layout = () => null;
    expect((await arrangeGroup({ groups: [h.group], selected: 'h', log: h.log }, h.deps)).ok).toBe(false);
  });
});

// Часть 4 (Стас 27.11): ребёнок со своей группой (coord) — в первой зоне под
// head, его дети — в стопку второй зоны вместе с прямыми детьми head.
describe('coord в группе', () => {
  const Z = R['3:4'];
  const GROUPS = [['co', 'e1', 'e2'], ['h', 'co', 'd']];

  function coordHarness({ over = {}, active = 1, mode, groups = GROUPS, extra = [] } = {}) {
    const raised = [];
    const windows = new Map();
    const sessions = [];
    const add = (id, wid, title, bounds) => {
      const o = over[id] ?? {};
      const w = win(wid, o.bounds ?? bounds);
      w.bringToTop = vi.fn(() => raised.push(wid));
      windows.set(wid, w);
      sessions.push({ id, title, open: o.closed ? false : true, windowId: wid, desktop: o.desktop ?? 1 });
    };
    add('h', 1, 'head-session', R['3:4']);
    add('co', 20, 'co-x', { x: 100, y: 100, width: 600, height: 400 });
    add('e1', 21, '.e1', { x: 150, y: 150, width: 600, height: 400 });
    add('e2', 22, '.e2', { x: 200, y: 200, width: 600, height: 400 });
    add('d', 10, 'd', { x: 250, y: 250, width: 600, height: 400 });
    for (const [id, wid] of extra) add(id, wid, id, { x: 300, y: 300, width: 600, height: 400 });
    const placed = [];
    const deps = {
      cfg: () => ({ headZones: HZ, headZonesProblems: [], ...(mode ? { childPlacement: mode } : {}) }),
      layout: () => LAYOUT,
      sessions: () => ({ ok: true, sessions }),
      getWindow: id => windows.get(id),
      activeId: () => active,
      desktopOf: async () => 0,
      place: vi.fn(async ({ w, rule }) => { placed.push({ id: w.id, ...rule }); w.bounds = rule.pos; return { changes: [{ name: 'bounds' }] }; }),
      focus: vi.fn(() => true),
    };
    return { deps, placed, raised, log: vi.fn(), groups };
  }

  it('coord в первой зоне под head, внуки в стопке после прямого ребёнка', async () => {
    const h = coordHarness();
    const res = await arrangeGroup({ groups: h.groups, selected: 'h', log: h.log }, h.deps);
    expect(res).toEqual({ ok: true, placed: 5 });
    expect(h.placed).toEqual([
      { id: 20, pos: R['3:1'] },
      { id: 1, pos: R['3:1'] },
      { id: 10, pos: third(Z, 0) },
      { id: 21, pos: third(Z, 1) },
      { id: 22, pos: third(Z, 2) },
    ]);
    expect(h.raised).toEqual([20, 1, 10, 21, 22]);
    expect(h.deps.focus).toHaveBeenCalledWith(1);
    expect(h.log).toHaveBeenCalledWith('claude-place group: head head-session, coord co-x, детей 3 из 3');
  });

  // Решение Стаса 06.12.2026: из окна coord раскладывается всё дерево корня, на
  // мониторе окна coord (монитор 1), а не на мониторе head (3).
  it('нажатие из окна coord раскладывает дерево корня на мониторе coord', async () => {
    const h = coordHarness({ active: 20 });
    await arrangeGroup({ groups: h.groups, selected: null, log: h.log }, h.deps);
    const Z1 = R['1:4'];
    expect(h.placed).toEqual([
      { id: 20, pos: R['1:3'] },
      { id: 1, pos: R['1:3'] },
      { id: 10, pos: third(Z1, 0) },
      { id: 21, pos: third(Z1, 1) },
      { id: 22, pos: third(Z1, 2) },
    ]);
  });

  // Стас 07.12: coord без своих детей (группы в `groups` нет) узнаётся по
  // имени `co-…` и тоже встаёт в первую зону под head, а не в стопку.
  it('coord без детей (по имени) — в первой зоне под head, поднят раньше head', async () => {
    const h = coordHarness({ groups: [['h', 'co', 'd']] });
    await arrangeGroup({ groups: h.groups, selected: 'h', log: h.log }, h.deps);
    expect(h.placed).toEqual([
      { id: 20, pos: R['3:1'] },
      { id: 1, pos: R['3:1'] },
      { id: 10, pos: R['3:4'] },
    ]);
    expect(h.raised).toEqual([20, 1, 10]);
    expect(h.log).toHaveBeenCalledWith('claude-place group: head head-session, coord co-x, детей 1 из 1');
  });

  // Единственный случай, когда coord оказывается над head: фокус по прежнему
  // правилу остаётся у активного окна.
  it('активен coord, выбран head — фокус остаётся у coord', async () => {
    const h = coordHarness({ active: 20 });
    await arrangeGroup({ groups: h.groups, selected: 'h', log: h.log }, h.deps);
    expect(h.placed[1]).toEqual({ id: 1, pos: R['3:1'] });
    expect(h.deps.focus).toHaveBeenCalledWith(20);
  });

  it('свёрнутый coord пропущен, его дети всё равно в стопке', async () => {
    const h = coordHarness({ over: { co: { bounds: { x: -32000, y: -32000, width: 160, height: 28 } } } });
    await arrangeGroup({ groups: h.groups, selected: 'h', log: h.log }, h.deps);
    expect(h.placed.map(p => p.id)).toEqual([1, 10, 21, 22]);
    expect(h.log).toHaveBeenCalledWith('claude-place group: окно сессии co свёрнуто или исчезло — пропущено');
    expect(h.log).toHaveBeenCalledWith('claude-place group: head head-session, детей 3 из 3');
  });

  it('coord с другого стола едет на стол head', async () => {
    const h = coordHarness({ over: { co: { desktop: 2 } } });
    await arrangeGroup({ groups: h.groups, selected: 'h', log: h.log }, h.deps);
    expect(h.placed[0]).toEqual({ id: 20, pos: R['3:1'], desktop: 1 });
  });

  it('глубина один уровень: правнук не двигается', async () => {
    const groups = [['e1', 'z'], ['co', 'e1', 'e2'], ['h', 'co', 'd']];
    const h = coordHarness({ groups, extra: [['z', 30]] });
    await arrangeGroup({ groups, selected: 'h', log: h.log }, h.deps);
    expect(h.placed.map(p => p.id)).toEqual([20, 1, 10, 21, 22]);
  });

  describe('deck', () => {
    it('внуки в колоду, выбран head — подняты coord и head', async () => {
      const h = coordHarness({ mode: 'deck' });
      await arrangeGroup({ groups: h.groups, selected: 'h', log: h.log }, h.deps);
      expect(h.placed).toEqual([
        { id: 20, pos: R['3:1'] },
        { id: 1, pos: R['3:1'] },
        ...[10, 21, 22].map(id => ({ id, pos: Z })),
      ]);
      expect(h.raised).toEqual([20, 1]);
      expect(h.deps.focus).toHaveBeenCalledWith(1);
    });

    // Внук выбранным здесь не бывает: он есть только в группе coord, и
    // pickGroup с ним раскладывает её. Выбран прямой ребёнок — он сверху.
    it('selected — прямой ребёнок: он сверху колоды после coord и head', async () => {
      const h = coordHarness({ mode: 'deck' });
      await arrangeGroup({ groups: h.groups, selected: 'd', log: h.log }, h.deps);
      expect(h.raised).toEqual([20, 1, 10]);
      expect(h.deps.focus).toHaveBeenCalledWith(10);
    });
  });
});

// Форма дерева снята `claude-wt tree --json` на nb 27.11.2026 (head → coord →
// два исполнителя), имена и id заменены нейтральными. Прямого ребёнка у head
// в тот момент не было — `kid-direct` добавлен. Группы — как их шлёт пикер
// (`place_order::group_ids`): от самого глубокого head к корню.
describe('живое дерево head → coord → исполнители', () => {
  const S = {
    head: { id: '00000000-0000-4000-8000-000000000001', title: 'head-a', wid: 1 },
    coord: { id: '00000000-0000-4000-8000-000000000002', title: 'coord-a', wid: 2 },
    code: { id: '00000000-0000-4000-8000-000000000003', title: 'kid-1', wid: 3 },
    data: { id: '00000000-0000-4000-8000-000000000004', title: 'kid-2', wid: 4 },
    direct: { id: '00000000-0000-4000-8000-000000000005', title: 'kid-direct', wid: 5 },
  };
  const groups = [
    [S.coord.id, S.code.id, S.data.id],
    [S.head.id, S.coord.id, S.direct.id],
  ];

  function liveHarness(active) {
    const raised = [];
    const windows = new Map();
    const sessions = Object.values(S).map((x, i) => {
      const w = win(x.wid, x === S.head ? R['3:4'] : { x: 2100 + 40 * i, y: 40 * i, width: 700, height: 500 });
      w.bringToTop = vi.fn(() => raised.push(x.title));
      windows.set(x.wid, w);
      return { id: x.id, title: x.title, open: true, windowId: x.wid, desktop: 1 };
    });
    const placed = [];
    const zoneName = pos => Object.entries(R).find(([, r]) => r.x === pos.x && r.width === pos.width)?.[0] ?? '?';
    const deps = {
      cfg: () => ({ headZones: HZ, headZonesProblems: [] }),
      layout: () => LAYOUT,
      sessions: () => ({ ok: true, sessions }),
      getWindow: id => windows.get(id),
      activeId: () => active,
      desktopOf: async () => 0,
      place: vi.fn(async ({ w, rule }) => {
        const t = Object.values(S).find(x => x.wid === w.id).title;
        placed.push({ окно: t, зона: zoneName(rule.pos), y: rule.pos.y });
        w.bounds = rule.pos;
        return { changes: [{ name: 'bounds' }] };
      }),
      focus: vi.fn(() => true),
    };
    return { deps, placed, raised, log: vi.fn() };
  }

  it('из окна head: head и coord в 3:1, coord под head, трое стопкой в 3:4', async () => {
    const h = liveHarness(S.head.wid);
    await arrangeGroup({ groups, selected: null, log: h.log }, h.deps);
    expect(h.placed).toEqual([
      { окно: 'coord-a', зона: '3:1', y: 0 },
      { окно: 'head-a', зона: '3:1', y: 0 },
      { окно: 'kid-direct', зона: '3:4', y: 0 },
      { окно: 'kid-1', зона: '3:4', y: 389 },
      { окно: 'kid-2', зона: '3:4', y: 778 },
    ]);
    expect(h.raised).toEqual(['coord-a', 'head-a', 'kid-direct', 'kid-1', 'kid-2']);
    expect(h.deps.focus).toHaveBeenCalledWith(S.head.wid);
    expect(h.log).toHaveBeenCalledWith('claude-place group: head head-a, coord coord-a, детей 3 из 3');
  });

  it('из окна coord: раскладывается всё дерево корня', async () => {
    const h = liveHarness(S.coord.wid);
    await arrangeGroup({ groups, selected: null, log: h.log }, h.deps);
    expect(h.placed.map(p => [p.окно, p.зона])).toEqual([
      ['coord-a', '3:1'], ['head-a', '3:1'], ['kid-direct', '3:4'], ['kid-1', '3:4'], ['kid-2', '3:4'],
    ]);
  });
});

// Монитор раскладки — «текущий»: окно выбранной сессии, с хоткея — активное окно
// (решение Стаса 06.12.2026). Фикстура: head на мониторе 3, дети c* на мониторе 1,
// чужая x на мониторе 1.
describe('монитор раскладки', () => {
  const posOf = h => Object.fromEntries(h.placed.map(p => [p.id, p.pos]));

  it('tile с сессии на другом мониторе — всё дерево на мониторе выбранной', async () => {
    const h = harness({ kids: 2 });
    const res = await arrangeGroup({ groups: [h.group], selected: 'c1', log: h.log }, h.deps);
    expect(res).toEqual({ ok: true, placed: 3 });
    const Z = R['1:4'];
    const half = Math.floor(Z.height / 2);
    expect(h.placed).toEqual([
      { id: 1, pos: R['1:3'] },
      { id: 10, pos: { ...Z, height: half } },
      { id: 11, pos: { ...Z, y: Z.y + half, height: Z.height - half } },
    ]);
    expect(h.log).toHaveBeenCalledWith('claude-place group: монитор окна c1 (1), не head (3)');
  });

  it('хоткей без selected — монитор активного окна', async () => {
    const h = harness({ kids: 1, active: 10 });
    await arrangeGroup({ groups: [h.group], selected: null, log: h.log }, h.deps);
    expect(posOf(h)[1]).toEqual(R['1:3']);
    expect(posOf(h)[10]).toEqual(R['1:4']);
  });

  it('хоткей: активное окно не окно сессии — отказ, как раньше', async () => {
    const h = harness({ kids: 1, active: 777 });
    const res = await arrangeGroup({ groups: [h.group], selected: null, log: h.log }, h.deps);
    expect(res.ok).toBe(false);
    expect(h.placed).toEqual([]);
  });

  it('selected — head: монитор head, активное окно на другом мониторе не влияет', async () => {
    const h = harness({ kids: 1, active: 10 });
    await arrangeGroup({ groups: [h.group], selected: 'h', log: h.log }, h.deps);
    expect(posOf(h)[1]).toEqual(R['3:1']);
    expect(posOf(h)[10]).toEqual(R['3:4']);
  });

  it('монитор выбранной не в headZones — монитор head, без warn', async () => {
    const h = harness({ kids: 1, kidOverrides: { 0: { bounds: { x: -1000, y: 0, width: 500, height: 500 } } } });
    await arrangeGroup({ groups: [h.group], selected: 'c0', log: h.log }, h.deps);
    expect(posOf(h)[1]).toEqual(R['3:1']);
    expect(h.log).not.toHaveBeenCalledWith(expect.stringContaining('не в claudeWt.headZones'), 'warn');
  });

  it('монитор выбранной и head вне headZones — warn про head и наименьший монитор', async () => {
    const h = harness({
      kids: 1,
      headBounds: { x: -1000, y: 0, width: 500, height: 500 },
      kidOverrides: { 0: { bounds: { x: -900, y: 0, width: 400, height: 400 } } },
    });
    await arrangeGroup({ groups: [h.group], selected: 'c0', log: h.log }, h.deps);
    expect(posOf(h)[1]).toEqual(R['1:3']);
    expect(h.log).toHaveBeenCalledWith(expect.stringContaining('монитор head (2) не в claudeWt.headZones'), 'warn');
  });

  it('окно выбранной свёрнуто — монитор head', async () => {
    const h = harness({ kids: 1, kidOverrides: { 0: { bounds: { x: -32000, y: -32000, width: 160, height: 28 } } } });
    await arrangeGroup({ groups: [h.group], selected: 'c0', log: h.log }, h.deps);
    expect(posOf(h)[1]).toEqual(R['3:1']);
  });

  it('выбранная сессия не открыта здесь — монитор head', async () => {
    const h = harness({ kids: 1, kidOverrides: { 0: { closed: true } } });
    await arrangeGroup({ groups: [h.group], selected: 'c0', log: h.log }, h.deps);
    expect(posOf(h)[1]).toEqual(R['3:1']);
  });
});
