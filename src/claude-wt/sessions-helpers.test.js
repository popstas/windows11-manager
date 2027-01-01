import { describe, it, expect, vi } from 'vitest';
import { indexSessions, indexBackgroundAgents, indexShellSessions, indexDeploys, indexCacheAts, indexProjectOwners, indexTasks, indexHeads, indexLeaves, indexVendors, codexChildIds, compareSessions, hasHookStamp, indexContexts, indexRows } from './sessions-helpers.js';
import { resolveSession } from './tracker-helpers.js';
import { stripTitleDecoration } from './title-helpers.js';

const session = (over = {}) => ({
  id: 'a1', cwd: '/home/popstas/p', title: 'ccfzf', mtime: 100, live: false, ...over,
});

describe('indexSessions', () => {
  it('indexes sessions by title', () => {
    const index = indexSessions({ sessions: [session()] });
    expect(index.ccfzf).toEqual({ id: 'a1', cwd: '/home/popstas/p', title: 'ccfzf', live: false, ambiguous: false });
  });

  it('prefers a live session over a dead one with the same title', () => {
    const index = indexSessions({ sessions: [
      session({ id: 'dead', mtime: 500, live: false }),
      session({ id: 'live', mtime: 100, live: true }),
    ] });
    expect(index.ccfzf.id).toBe('live');
    expect(index.ccfzf.ambiguous).toBe(false);
  });

  it('prefers the newer session when liveness is equal', () => {
    const index = indexSessions({ sessions: [
      session({ id: 'old', mtime: 100 }),
      session({ id: 'new', mtime: 900 }),
    ] });
    expect(index.ccfzf.id).toBe('new');
  });

  it('marks a title ambiguous when the top two are indistinguishable', () => {
    const index = indexSessions({ sessions: [
      session({ id: 'x', mtime: 100, live: true }),
      session({ id: 'y', mtime: 100, live: true }),
    ] });
    expect(index.ccfzf.ambiguous).toBe(true);
  });

  it('skips entries without an id or a title', () => {
    const index = indexSessions({ sessions: [
      session({ id: '', title: 'no-id' }),
      session({ title: '', id: 'no-title' }),
      session({ id: 'ok', title: 'ok' }),
    ] });
    expect(Object.keys(index)).toEqual(['ok']);
  });

  it('indexes a decorated dump title under its bare form', () => {
    // В окне заголовок приходит со статус-глифом Claude Code, в дампе — без
    // него. Индекс ключуется той же формой, в которой заголовок сравнивается.
    const index = indexSessions({ sessions: [session({ title: '✳ ccfzf' })] });
    expect(index.ccfzf.id).toBe('a1');
    expect(index.ccfzf.title).toBe('✳ ccfzf');
  });

  it('treats decorated and bare spellings of one title as the same session', () => {
    const index = indexSessions({ sessions: [
      session({ id: 'x', title: '✳ ccfzf', mtime: 100, live: true }),
      session({ id: 'y', title: 'ccfzf', mtime: 100, live: true }),
    ] });
    expect(Object.keys(index)).toEqual(['ccfzf']);
    expect(index.ccfzf.ambiguous).toBe(true);
  });

  it('returns an empty index for a missing or malformed dump', () => {
    expect(indexSessions(null)).toEqual({});
    expect(indexSessions({})).toEqual({});
    expect(indexSessions({ sessions: 'nope' })).toEqual({});
  });

  it('берёт отметку активности из дампа и не ходит по сети', () => {
    const probe = vi.fn(() => 0);
    const index = indexSessions({ sessions: [
      { id: 'stale', title: 'ccfzf', cwd: '/p', mtime: 900, live: true, activityAt: 100 },
      { id: 'fresh', title: 'ccfzf', cwd: '/p', mtime: 100, live: false, activityAt: 900 },
    ] }, probe);
    expect(index.ccfzf.id).toBe('fresh');
    expect(probe).not.toHaveBeenCalled();
  });

  it('ранжирует по отметке из дампа и без сетевой функции вовсе', () => {
    // Читатель может быть позван без progressDir — раньше это значило
    // «сравнивать только по live и mtime», и работающая сессия с live: false
    // проигрывала мёртвой тёзке. Поле в дампе снимает и этот случай.
    const index = indexSessions({ sessions: [
      { id: 'stale', title: 'ccfzf', cwd: '/p', mtime: 900, live: true, activityAt: 100 },
      { id: 'fresh', title: 'ccfzf', cwd: '/p', mtime: 100, live: false, activityAt: 900 },
    ] });
    expect(index.ccfzf.id).toBe('fresh');
  });

  it('запись без отметки идёт в пробу, даже если у соседки по группе она есть', () => {
    // Смешанный дамп бывает между поколениями писателя. Откат к сети —
    // по-записочный: соседняя запись со своим activityAt не должна глушить
    // пробу для той, у которой поля нет.
    const probe = vi.fn(id => (id === 'none' ? 5000 : 0));
    const index = indexSessions({ sessions: [
      { id: 'has', title: 'ccfzf', cwd: '/p', mtime: 100, live: false, activityAt: 900 },
      { id: 'none', title: 'ccfzf', cwd: '/p', mtime: 900, live: true },
    ] }, probe);
    expect(index.ccfzf.id).toBe('none');
    expect(probe).toHaveBeenCalledWith('none');
    expect(probe).not.toHaveBeenCalledWith('has');
  });

  it('устаревшая отметка в дампе не побеждает свежую пробу у тёзки без поля', () => {
    // Ровно тот отказ, который давала групповая калитка: X несёт старый
    // activityAt, у Y поля нет вовсе, но Y работает прямо сейчас — и её
    // проба это подтверждает. Окно обязано уйти к Y, а не к X по умолчанию.
    const probe = vi.fn(id => (id === 'Y' ? 9000 : 0));
    const index = indexSessions({ sessions: [
      { id: 'X', title: 'ccfzf', cwd: '/p', mtime: 900, live: true, activityAt: 5 },
      { id: 'Y', title: 'ccfzf', cwd: '/p', mtime: 100, live: false },
    ] }, probe);
    expect(index.ccfzf.id).toBe('Y');
  });
});

describe('compareSessions', () => {
  it('returns 0 for sessions with equal liveness and mtime', () => {
    expect(compareSessions(session(), session({ id: 'b1' }))).toBe(0);
  });
});

describe('indexSessions with agent activity', () => {
  const dump = {
    sessions: [
      { id: 'stale', title: 'shared', cwd: '/a', live: true, mtime: 1000 },
      { id: 'working', title: 'shared', cwd: '/a', live: false, mtime: 2000 },
    ],
  };

  it('believes the hook over the dump when they disagree about who is alive', () => {
    // Measured 2026-08-01: two sessions shared the title `shared`, the one
    // actually running was marked live=false and a dead one carried
    // live=true. The hook fires on every tool call of a real agent, so a
    // fresh write from it outweighs any flag in the dump.
    const activity = id => (id === 'working' ? 5000 : 0);
    expect(indexSessions(dump, activity).shared.id).toBe('working');
  });

  it('falls back to the dump when the hook knows nothing', () => {
    expect(indexSessions(dump, () => 0).shared.id).toBe('stale');
    expect(indexSessions(dump).shared.id).toBe('stale');
  });

  it('prefers the more recent of two sessions the hook has seen', () => {
    const activity = id => (id === 'working' ? 9000 : 8000);
    expect(indexSessions(dump, activity).shared.id).toBe('working');
  });

  it('сессия без отметки хука не проигрывает тёзке по одному факту наличия отметки', () => {
    // Замерено 2026-08-12: две живые сессии `obsidian-agent-workspace`. У той,
    // в которой человек работал, activityAt был 0 — хук ещё не срабатывал ни
    // разу, — а у суточной тёзки лежала позавчерашняя отметка. Ноль сравнивался
    // с ней как число, окно уходило к старой, у выбранной в пикере сессии окна
    // «не было», и вместо подъёма открывалось второе окно. Ноль значит «не
    // знаем», а не «активности не было с 1970 года»: сравнивать в этом случае
    // надо то, что есть у обеих, — свежесть транскрипта.
    const twins = { sessions: [
      { id: 'old', title: 'twin', cwd: '/p', live: true, mtime: 1000, activityAt: 900 },
      { id: 'fresh', title: 'twin', cwd: '/p', live: true, mtime: 5000, activityAt: 0 },
    ] };
    expect(indexSessions(twins).twin.id).toBe('fresh');
  });

  it('но отсутствие отметки само по себе не побеждает: транскрипт старее — проигрывает', () => {
    const twins = { sessions: [
      { id: 'old', title: 'twin', cwd: '/p', live: true, mtime: 1000, activityAt: 900 },
      { id: 'stale', title: 'twin', cwd: '/p', live: true, mtime: 500, activityAt: 0 },
    ] };
    expect(indexSessions(twins).twin.id).toBe('old');
  });

  it('never asks about a title only one session claims', () => {
    // Every question is a stat over a network share; with no rival there is
    // nothing to decide.
    const asked = [];
    const one = { sessions: [{ id: 'solo', title: 'alone', cwd: '/a', live: true, mtime: 1 }] };
    indexSessions(one, id => { asked.push(id); return 0; });
    expect(asked).toEqual([]);
  });

  it('still reports a tie as ambiguous', () => {
    const tied = {
      sessions: [
        { id: 'a', title: 'same', cwd: '/x', live: true, mtime: 100 },
        { id: 'b', title: 'same', cwd: '/x', live: true, mtime: 100 },
      ],
    };
    expect(indexSessions(tied, () => 0).same.ambiguous).toBe(true);
  });
});

describe('indexSessions без activityAt в дампе', () => {
  const twin = (id, mtime, over = {}) => ({
    id, title: 'ExpertizeMe', cwd: '/p', mtime, live: false, ...over,
  });

  it('спрашивает про каждый id не больше одного раза за сборку, и сортировка остаётся верной', () => {
    // Раньше каждое сравнение внутри sort() било в сеть заново — 354
    // обращения на 200 сессий. mtime у всех троих одинаков нарочно: победителя
    // должна решать только проба, а не случайное совпадение с сортировкой по
    // mtime, — так тест ловит и сломанный порядок, а не только число вызовов.
    const stamps = { a: 100, b: 300, c: 200 };
    const probe = vi.fn(id => stamps[id] ?? 0);
    const index = indexSessions({ sessions: [twin('a', 1), twin('b', 1), twin('c', 1)] }, probe);
    expect(index.ExpertizeMe.id).toBe('b');
    expect(new Set(probe.mock.calls.map(c => c[0])).size).toBe(probe.mock.calls.length);
  });

  it('не спрашивает дважды и про пару, которую отдельно проверяет ambiguous', () => {
    // 'x' и 'y' делят одну пробу — ambiguous будет true, а вычисление этого
    // поля зовёт compare(best, second) ещё раз, отдельно от сортировки. Без
    // памятки это второй сетевой stat за ту же пару.
    const probe = vi.fn(() => 500);
    const index = indexSessions({ sessions: [twin('x', 1), twin('y', 1)] }, probe);
    expect(index.ExpertizeMe.ambiguous).toBe(true);
    expect(probe).toHaveBeenCalledTimes(2);
    expect(new Set(probe.mock.calls.map(c => c[0]))).toEqual(new Set(['x', 'y']));
  });
});

describe('background agents', () => {
  const bg = (over = {}) => session({
    id: 'child', kind: 'background', parent: 'a1', live: true, mtime: 200, ...over,
  });

  it('keeps a background agent out of the title index', () => {
    // Форк наследует заголовок родителя и работает вместо него, то есть по
    // любому признаку выигрывает окно, в котором его нет.
    const index = indexSessions({ sessions: [session(), bg()] });
    expect(index.ccfzf.id).toBe('a1');
  });

  it('leaves a title with nothing but background agents unindexed', () => {
    expect(indexSessions({ sessions: [bg()] })).toEqual({});
  });

  it('groups background agents under their parent, newest first', () => {
    const agents = indexBackgroundAgents({ sessions: [
      session(),
      bg({ id: 'old', mtime: 100 }),
      bg({ id: 'new', mtime: 900 }),
    ] });
    expect(agents.a1.map(a => a.id)).toEqual(['new', 'old']);
    expect(agents.a1[0]).toEqual({ id: 'new', title: 'ccfzf', live: true });
  });

  it('ignores a background agent whose parent is unknown', () => {
    expect(indexBackgroundAgents({ sessions: [bg({ parent: '' })] })).toEqual({});
  });

  it('yields nothing for a dump without agents', () => {
    expect(indexBackgroundAgents({ sessions: [session()] })).toEqual({});
    expect(indexBackgroundAgents(null)).toEqual({});
  });
});

describe('hasHookStamp', () => {
  // Общая калитка со stampOf (см. её докстринг) и с dumpNeedsHookStamps в
  // sessions.js — sessions.js своего условия не заводит, а зовёт эту же
  // функцию, так что расхождение между «нужны ли сетевые отметки» и «откуда
  // stampOf берёт число» структурно исключено, а не просто протестировано.
  it('верно для записи со своей отметкой, даже нулевой', () => {
    expect(hasHookStamp({ activityAt: 0 })).toBe(true);
    expect(hasHookStamp({ activityAt: 900 })).toBe(true);
  });

  it('ложно, когда отметки нет вовсе', () => {
    expect(hasHookStamp({})).toBe(false);
    expect(hasHookStamp({ activityAt: undefined })).toBe(false);
    expect(hasHookStamp({ activityAt: NaN })).toBe(false);
    expect(hasHookStamp(null)).toBe(false);
  });
});

describe('indexDeploys', () => {
  const d = (target, over = {}) => ({ target, branch: 'feat/x', pr: 7, since: '2026-12-05T10:00:00Z', ...over });

  it('id живого держателя → его захваты по target, без лишних полей', () => {
    const got = indexDeploys({ sessions: [
      { id: 'a', live: true, deploy: [d('nb:ccfzf-picker', { extra: 1 }), d('mac:ccfzf-picker', { pr: null })] },
      { id: 'b', live: true, deploy: [d('pc-virt:ccfzf')] },
    ] });
    expect(got).toEqual({
      a: [d('mac:ccfzf-picker', { pr: null }), d('nb:ccfzf-picker')],
      b: [d('pc-virt:ccfzf')],
    });
  });

  it('без захватов, у мёртвой сессии и в дампе без поля — ключа нет', () => {
    expect(indexDeploys({ sessions: [
      { id: 'a', live: true },
      { id: 'b', live: true, deploy: [] },
      { id: 'c', live: false, deploy: [d('nb:windows11-manager')] },
      { id: 'e', live: true, deploy: 'nb:windows11-manager' },
      { id: 'f', live: true, deploy: [null, { branch: 'x' }, d('')] },
    ] })).toEqual({});
    expect(indexDeploys(null)).toEqual({});
  });
});

describe('indexShellSessions', () => {
  it('берёт только живые сессии со строгим shell: true', () => {
    const got = indexShellSessions({ sessions: [
      { id: 'a', live: true, shell: true },
      { id: 'b', live: true, shell: false },
      { id: 'c', live: false, shell: true },
      { id: 'd', live: true, shell: 'yes' },
      { id: '', live: true, shell: true },
    ] });
    expect([...got]).toEqual(['a']);
  });

  it('дамп ccfzf без поля — ни одной такой сессии', () => {
    expect(indexShellSessions({ sessions: [{ id: 'a', live: true, title: 't' }] }).size).toBe(0);
    expect(indexShellSessions(null).size).toBe(0);
  });
});

describe('indexProjectOwners', () => {
  // projectCwd ccfzf пишет в дамп, когда владелец сессии — не её каталог:
  // worktree рядом с основным репо, подкаталог, подмодуль. По нему менеджер
  // ищет иконку, значки и профиль терминала.
  it('id → projectCwd у сессий, чей владелец — другой каталог', () => {
    expect(indexProjectOwners({ sessions: [
      session({ id: 'w', cwd: '/p/repo.feat', projectCwd: '/p/repo' }),
      session({ id: 'm', cwd: '/p/repo' }),
    ] })).toEqual({ w: '/p/repo' });
  });

  it('берёт и проигравших тёзок, и фоновых: подъём идёт по id, не по заголовку', () => {
    expect(indexProjectOwners({ sessions: [
      session({ id: 'a', title: 'same', cwd: '/p/x.wt', projectCwd: '/p/x', mtime: 1 }),
      session({ id: 'b', title: 'same', cwd: '/p/y.wt', projectCwd: '/p/y', mtime: 2 }),
      session({ id: 'bg', kind: 'background', parent: 'a', cwd: '/p/x.wt', projectCwd: '/p/x' }),
    ] })).toEqual({ a: '/p/x', b: '/p/y', bg: '/p/x' });
  });

  it('projectCwd, равный cwd, пустой или не строка — не запись', () => {
    expect(indexProjectOwners({ sessions: [
      session({ id: 'same', cwd: '/p/x', projectCwd: '/p/x' }),
      session({ id: 'empty', projectCwd: '' }),
      session({ id: 'num', projectCwd: 5 }),
      { projectCwd: '/p/noid' },
    ] })).toEqual({});
  });

  it('дамп без поля (ccfzf до worktree) и битый дамп — пусто', () => {
    expect(indexProjectOwners({ sessions: [session()] })).toEqual({});
    expect(indexProjectOwners(null)).toEqual({});
    expect(indexProjectOwners({ sessions: 'x' })).toEqual({});
  });
});

describe('indexHeads', () => {
  it('берёт только непустую строку, которая не равна id самой сессии', () => {
    expect(indexHeads({ sessions: [
      { id: 'kid', headId: 'head' }, { id: 'self', headId: 'self' },
      { id: 'empty', headId: '' }, { id: 'num', headId: 7 }, { id: 'none' }, { headId: 'head' }, null,
    ] })).toEqual({ kid: 'head' });
    expect(indexHeads(null)).toEqual({});
    expect(indexHeads({ sessions: 'x' })).toEqual({});
  });
});

describe('indexLeaves', () => {
  it('хранит булев leaf как есть, и false тоже; без поля и не булев — пропуск', () => {
    expect(indexLeaves({ sessions: [
      { id: 'kid', leaf: true }, { id: 'head', leaf: false }, { id: 'old' }, { id: 'str', leaf: 'true' },
      { leaf: true }, null,
    ] })).toEqual({ kid: true, head: false });
  });

  it('старый дамп без leaf — пусто', () => {
    expect(indexLeaves({ sessions: [{ id: 'a', headId: 'h' }] })).toEqual({});
    expect(indexLeaves(null)).toEqual({});
    expect(indexLeaves({ sessions: 'x' })).toEqual({});
  });
});

describe('codex в дампе', () => {
  const codex = (over = {}) => session({
    id: 'x1', title: 'bus-smoke-codex', cwd: '/p/a', live: true, mtime: 200.7, activityAt: 210,
    kind: 'interactive', vendor: 'codex',
    agent: { state: 'review', summary: 'Готово', turnAt: 205, contextPct: 31 },
    ...over,
  });

  it.each([
    ['bus-smoke-codex'],
    ['✳ bus-smoke-codex'],
    ['⠂ bus-smoke-codex'],
    ['popstas | ✳ bus-smoke-codex'],
  ])('окно «%s» привязывается к строке codex', (windowTitle) => {
    const index = indexSessions({ sessions: [session(), codex()] });
    expect(stripTitleDecoration(windowTitle)).toBe('bus-smoke-codex');
    expect(resolveSession(stripTitleDecoration(windowTitle), index, {})).toEqual({ id: 'x1', cwd: '/p/a', live: true, ambiguous: false });
  });

  it('имена вида <суть>-codex и codex-* stripTitleDecoration не трогает', () => {
    for (const t of ['ccfzf-codex', 'codex-wt-head', 'bus-smoke-codex-2', 'co-codex-wt']) {
      expect(stripTitleDecoration(t)).toBe(t);
    }
  });

  it.each([
    [200.8, 'start', { mtime: 200.8, spawnId: 'start' }],
    [200, 'start', { spawnId: 'start' }],
    [200.8, '', { mtime: 200.8 }],
    [Infinity, 42, {}],
    [undefined, undefined, {}],
  ])('indexVendors независимо отбирает mtime=%s и spawnId=%s', (mtime, spawnId, expected) => {
    const { agent, vendor, ...fields } = indexVendors({ sessions: [codex({ activityAt: 200, mtime, spawnId })] }).x1;
    expect(vendor).toBe('codex');
    expect(agent.updated).toBe(200);
    expect(fields).toEqual(expected);
  });

  it('indexVendors: только codex и agy, agent с updated из activityAt', () => {
    const agy = { ...codex({ id: 'a1', title: 'agy-adopt' }), vendor: 'agy' };
    expect(indexVendors({ sessions: [session(), codex(), agy] })).toEqual({
      x1: { vendor: 'codex', agent: { state: 'review', summary: 'Готово', turnAt: 205, contextPct: 31, updated: 210 } },
      a1: { vendor: 'agy', agent: { state: 'review', summary: 'Готово', turnAt: 205, contextPct: 31, updated: 210 } },
    });
  });

  it('indexVendors: без activityAt updated — mtime, без agent — null', () => {
    expect(indexVendors({ sessions: [codex({ activityAt: undefined })] }).x1.agent.updated).toBe(200);
    expect(indexVendors({ sessions: [codex({ agent: undefined })] })).toEqual({ x1: { vendor: 'codex', agent: null } });
  });

  it('indexVendors: сохраняет дробный mtime, когда он новее целого updated', () => {
    const got = indexVendors({ sessions: [codex({ activityAt: 200, mtime: 200.8 })] }).x1;
    expect(got).toMatchObject({ agent: { updated: 200 }, mtime: 200.8 });
  });

  it('indexVendors: строка Claude с agent не попадает', () => {
    expect(indexVendors({ sessions: [
      session({ agent: { state: 'active' } }),
      session({ id: 'z', vendor: 'claude', agent: { state: 'active' } }),
    ] })).toEqual({});
    expect(indexVendors(null)).toEqual({});
  });

  it('строка неизвестного агента попадает в vendors, не в contexts', () => {
    const d = { sessions: [
      { id: 'z1', vendor: 'zzz', agent: { state: 'idle' }, mtime: 5 },
      { id: 'c1', vendor: '', agent: { contextPct: 40 } },
    ] };
    expect(indexVendors(d)).toEqual({ z1: { vendor: 'zzz', agent: { state: 'idle', updated: 5 } } });
    expect(Object.keys(indexContexts(d))).toEqual(['c1']);
  });

  it('индекс заголовков с codex для строк Claude не меняется', () => {
    const claude = [session(), session({ id: 'b2', title: 'other' })];
    expect(indexSessions({ sessions: [...claude, codex()] })).toEqual({
      ...indexSessions({ sessions: claude }),
      'bus-smoke-codex': { id: 'x1', cwd: '/p/a', title: 'bus-smoke-codex', live: true, ambiguous: false },
    });
  });
});

describe('codexChildIds', () => {
  const dump = { sessions: [
    session({ id: 'claude-kid', headId: 'h1' }),
    session({ id: 'claude-head' }),
    session({ id: 'x-kid', title: 'bus-smoke-codex', vendor: 'codex', headId: 'h1' }),
    session({ id: 'x-free', title: 'ccfzf-codex', vendor: 'codex' }),
    session({ id: 'x-self', title: 'self-codex', vendor: 'codex', headId: 'x-self' }),
  ] };

  it('только codex-строки с headId; Claude-ребёнок с headId сюда не попадает', () => {
    expect(codexChildIds(indexVendors(dump), indexHeads(dump))).toEqual(new Set(['x-kid']));
  });

  it('пустые и отсутствующие индексы — пусто', () => {
    expect(codexChildIds(undefined, undefined)).toEqual(new Set());
    expect(codexChildIds({ x: { vendor: 'codex' } }, {})).toEqual(new Set());
  });
});

describe('indexTasks', () => {
  it('id сессий с непустой задачей вольта; без поля и с пустым — нет', () => {
    expect(indexTasks({ sessions: [
      { id: 'a', task: 'Сделать доску' }, { id: 'b', task: '' }, { id: 'c', task: '   ' }, { id: 'd' },
      { id: 'e', task: { text: 'Задача', done: false } }, { id: 'f', task: { text: '' } }, { task: 'без id' },
    ] })).toEqual({ a: true, e: true });
  });

  it('дамп без sessions — пусто', () => {
    expect(indexTasks(null)).toEqual({});
    expect(indexTasks({})).toEqual({});
  });
});

describe('indexContexts — контекст строк Claude из дампа', () => {
  const dump = { sessions: [
    { id: 'c1', agent: { state: 'idle', contextPct: 8, contextTokens: 84520.7, compactPct: 21, compactAt: 200 } },
    { id: 'c2', agent: { state: 'idle', contextPct: 12, contextTokens: null, compactPct: 140 } },
    { id: 'c3', agent: { state: 'idle', contextPct: 0, compactAt: 'вчера' } },
    { id: 'c4' },
    { id: 'x1', vendor: 'codex', agent: { contextPct: 40, compactAt: 200 } },
  ] };

  it('берёт четыре поля контекста и только у Claude', () => {
    expect(indexContexts(dump)).toEqual({
      c1: { contextPct: 8, contextTokens: 84520.7, compactPct: 21, compactAt: 200 },
      c2: { contextPct: 12, contextTokens: null, compactPct: 140 },
      c3: { contextPct: 0, compactAt: 'вчера' },
    });
  });
});

describe('indexCacheAts', () => {
  it('id → cacheAt только у живых с положительным числом', () => {
    expect(indexCacheAts({ sessions: [
      { id: 'a', live: true, cacheAt: 1800000000 },
      { id: 'b', live: false, cacheAt: 1800000000 },
      { id: 'c', live: true },
      { id: 'd', live: true, cacheAt: 0 },
      { id: 'e', live: true, cacheAt: '1800000000' },
      { live: true, cacheAt: 1800000000 },
    ] })).toEqual({ a: 1800000000 });
  });

  it('дамп без поля (ccfzf старше) или пустой — пусто', () => {
    expect(indexCacheAts({ sessions: [{ id: 'a', live: true }] })).toEqual({});
    expect(indexCacheAts(null)).toEqual({});
  });
});

describe('строка Claude файла дампа (`ccfzf --dump`) с частичным agent', () => {
  // Форма файла, не `--state`: у `agent` нет state и updated, нулевые ключи опущены.
  const bare = {
    id: 'c1', kind: 'interactive', title: 'compacted', cwd: '/p/x', live: true, mtime: 100.5, activityAt: 101,
    headId: 'h', leaf: true, cacheAt: 90,
  };
  const file = (row) => ({ generated: 200, sessions: [row], shown: 1, total: 1 });
  const dump = file({ ...bare, agent: { contextPct: 8, compactAt: 95 } });

  it('не делает строку вендором и не меняет прочие индексы', () => {
    expect(indexVendors(dump)).toEqual({});
    expect(codexChildIds(indexVendors(dump), indexHeads(dump))).toEqual(new Set());
    for (const index of [indexSessions, indexHeads, indexLeaves, indexCacheAts, hasHookStamp]) {
      expect(index(dump)).toEqual(index(file(bare)));
    }
  });

  it('даёт только контекст, отсутствующие ключи остаются пустыми', () => {
    expect(indexContexts(dump)).toEqual({ c1: { contextPct: 8, compactAt: 95 } });
  });
});

describe('indexRows', () => {
  it('lost: true доезжает, иное значение и его отсутствие поля не дают', () => {
    const rows = indexRows({ sessions: [{ id: 'a', lost: true }, { id: 'b', lost: 'yes' }, { id: 'c' }] });
    expect(rows.a.lost).toBe(true);
    expect(rows.b).not.toHaveProperty('lost');
    expect(rows.c).not.toHaveProperty('lost');
  });

  it('cwd, заголовок и агент по id, закрытые тоже; фоновые агенты не в счёт', () => {
    const rows = indexRows({ sessions: [
      { id: 'a', cwd: '/p/a', title: 'one', live: false },
      { id: 'b', vendor: 'codex' },
      { id: 'c', kind: 'background' },
    ] });
    expect(rows).toEqual({ a: { cwd: '/p/a', title: 'one', vendor: '' }, b: { cwd: '', title: '', vendor: 'codex' } });
  });
});
