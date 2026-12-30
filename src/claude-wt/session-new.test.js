import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, expect, vi, beforeEach, afterAll } from 'vitest';

// project.js тянет за собой нативный модуль окон — здесь он не нужен.
vi.mock('./project.js', () => ({ focusSpawnedWindow: vi.fn(), focusNewTerminalWindow: vi.fn(), placeSpawnedWindow: vi.fn() }));
vi.mock('./child-place.js', () => ({ placeChildWindow: vi.fn() }));
vi.mock('./view.js', () => ({ claudeWtSessions: vi.fn(() => ({ ok: false })) }));
vi.mock('./index.js', () => ({ getClaudeWtConfig: vi.fn() }));
// Реестр детей пишется настоящий, но во временный каталог.
const statePath = vi.hoisted(() => ({ value: '' }));
vi.mock('../config.js', async importOriginal => ({
  ...await importOriginal(),
  getConfig: () => ({ claudeWt: { statePath: statePath.value } }),
}));
vi.mock('../windows.js', () => ({
  getWindows: vi.fn(() => []),
  getActiveWindowId: vi.fn(() => 0),
  getWindowById: vi.fn(() => null),
  focusWindowById: vi.fn(() => false),
  placeWindowBelow: vi.fn(() => ({ ok: false, reason: 'mock' })),
}));

const { openNewSession, restoreFocus } = await import('./session-new.js');
const { mergeClaudeWtConfig } = await import('./daemon-helpers.js');
const { readChildren } = await import('./child-registry.js');
const { createChildIds } = await import('./child-ids.js');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'w11m-session-new-'));
let runs = 0;
beforeEach(() => {
  runs += 1;
  statePath.value = path.join(tmp, String(runs), 'state.json');
});
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

// Шаблон из config.example.yaml: обёртка ~/bin/claude-wt-new сама делает
// `$SHELL -ic 'cd …'` (иначе не сработает chpwd и телеметрия уйдёт без
// project=), здесь — только позиционные аргументы ей.
const REMOTE = `exec ~/bin/claude-wt-new '{cwd}' '{name}' '{sessionId}' '{promptFile}' '{permissionMode}' '{head}' '{headId}'`;

const cfg = mergeClaudeWtConfig({
  launchSession: { args: ['ssh', '-A', 'popstas@pc-virt.popstas.pro', '-t', REMOTE] },
  projects: [{ name: 'ExpertizeMe', cwd: '/vault', profiles: { wt: 'Expertize' } }],
});

const ID = '11111111-2222-4333-8444-555555555555';
const BODY = { cwd: '/vault', name: 'task-a', promptFile: '/tmp/head/task-a.md', head: 'boss' };

function run(body = BODY, over = {}) {
  const spawned = [];
  const spawnProcess = vi.fn((command, args) => {
    spawned.push({ command, args });
    return { unref() {} };
  });
  // Окно не находится никогда: ответ не должен его ждать.
  const focusByTitle = vi.fn(() => new Promise(() => {}));
  const focusNew = vi.fn(() => new Promise(() => {}));
  return openNewSession(body, {
    cfg, spawnProcess, focusByTitle, focusNew, listWindows: () => [], newId: () => ID, mark: () => {}, ...over,
  }).then(res => ({ res, spawned, focusByTitle, focusNew }));
}

describe('openNewSession', () => {
  it('spawns wt -> ssh -> claude-wt-new with the project profile and answers at once', async () => {
    const { res, spawned, focusByTitle } = await run();
    expect(res).toEqual({ ok: true, action: 'spawn', sessionId: ID, name: 'task-a' });
    expect(spawned).toEqual([{
      command: 'wt.exe',
      args: [
        '-w', '-1', '-p', 'Expertize',
        'ssh', '-A', 'popstas@pc-virt.popstas.pro', '-t',
        `exec ~/bin/claude-wt-new '/vault' 'task-a' '${ID}' '/tmp/head/task-a.md' '-' 'boss' '-'`,
      ],
    }]);
    expect(focusByTitle).toHaveBeenCalledWith('task-a', expect.any(Object));
  });

  it('with a cursor the window is caught by hwnd, not by title', async () => {
    const { focusByTitle, focusNew } = await run({ ...BODY, cursor: { x: 10, y: 20 } });
    // Без head и зоны это новое окно — ему положена зона по умолчанию.
    expect(focusNew).toHaveBeenCalledWith(expect.any(Set), expect.objectContaining({ defaultZone: true }));
    expect(focusByTitle).not.toHaveBeenCalled();
  });

  it('403 outside the whitelist spawns nothing', async () => {
    const { res, spawned } = await run({ ...BODY, cwd: '/etc' });
    expect(res).toMatchObject({ ok: false, status: 403 });
    expect(spawned).toEqual([]);
  });

  it('500 for an empty launchSession instead of a bare terminal', async () => {
    const { res, spawned } = await run(BODY, { cfg: mergeClaudeWtConfig({ projects: [{ name: 'v', cwd: '/vault' }] }) });
    expect(res).toEqual({ ok: false, status: 500, reason: 'claudeWt.launchSession.args is empty' });
    expect(spawned).toEqual([]);
  });

  it('500 when spawn throws', async () => {
    const spawnProcess = vi.fn(() => { throw new Error('ENOENT wt.exe'); });
    const { res } = await run(BODY, { spawnProcess });
    expect(res).toEqual({ ok: false, status: 500, action: 'spawn', reason: 'ENOENT wt.exe' });
  });

  // Ребёнок head-сессии ставится по зоне: хвост идёт по имени сессии (там
  // есть хук place), а курсор остаётся только для отката.
  describe('ребёнок head', () => {
    const ZCFG = mergeClaudeWtConfig({
      launchSession: { args: ['ssh', '-A', 'popstas@pc-virt.popstas.pro', '-t', REMOTE] },
      projects: [{ name: 'ExpertizeMe', cwd: '/vault', profiles: { wt: 'Expertize' } }],
      headZones: { 1: [3, 4] },
    });
    const HEAD_ID = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';

    it('с headId хвост идёт по имени даже при cursor, и в нём есть place', async () => {
      const { focusByTitle, focusNew } = await run({ ...BODY, headId: HEAD_ID, cursor: { x: 10, y: 20 } }, { cfg: ZCFG });
      expect(focusNew).not.toHaveBeenCalled();
      expect(focusByTitle).toHaveBeenCalledWith('task-a', expect.objectContaining({ place: expect.any(Function) }));
    });

    // Решение Стаса 04.12: окно ребёнка head не берёт фокус никогда, на любом
    // столе — хвост без фокуса и без перехода на стол.
    it('с headId хвост без фокуса: raise: false', async () => {
      const { focusByTitle } = await run({ ...BODY, headId: HEAD_ID }, { cfg: ZCFG });
      expect(focusByTitle).toHaveBeenCalledWith('task-a', expect.objectContaining({ raise: false }));
    });

    it('с явной zone хвост тоже без фокуса', async () => {
      const { focusByTitle } = await run({ ...BODY, zone: { monitor: 1, position: 4 } }, { cfg: ZCFG });
      expect(focusByTitle).toHaveBeenCalledWith('task-a', expect.objectContaining({ raise: false }));
    });

    it('место нашлось — окно в зоне, фокус не возвращают, раз его никто не брал', async () => {
      const placeChild = vi.fn(async () => ({ desktop: 1, focus: false }));
      const placeOld = vi.fn();
      const focusPrev = vi.fn(() => true);
      const activeId = vi.fn(() => 100); // до spawn и после — то же окно человека
      const { focusByTitle } = await run({ ...BODY, headId: HEAD_ID }, {
        cfg: ZCFG, placeChild, placeOld, activeId, focusPrev, getWindow: () => ({}),
      });
      const opts = focusByTitle.mock.calls[0][1];
      expect(opts.raise).toBe(false);
      expect(await opts.place({ id: 5 }, 'task-a', () => 0, null)).toEqual({ desktop: 1, focus: false });
      expect(placeOld).not.toHaveBeenCalled();
      expect(focusPrev).not.toHaveBeenCalled();
    });

    it('верная zone доезжает до placeChild', async () => {
      const placeChild = vi.fn(async () => ({ desktop: 1, focus: false }));
      const { focusByTitle } = await run({ ...BODY, zone: { monitor: 1, position: 4 } }, { cfg: ZCFG, placeChild });
      const { place } = focusByTitle.mock.calls[0][1];
      const w = { id: 5 };
      expect(await place(w, 'task-a', () => 0, null)).toEqual({ desktop: 1, focus: false });
      expect(placeChild).toHaveBeenCalledWith(w, expect.objectContaining({
        sessionId: ID, headId: null, zone: { monitor: 1, position: 4 }, name: 'task-a',
      }));
    });

    it('чужая zone — 400, и spawn не звался', async () => {
      const { res, spawned } = await run({ ...BODY, zone: { monitor: 2, position: 1 } }, { cfg: ZCFG });
      expect(res).toMatchObject({ ok: false, status: 400 });
      expect(spawned).toEqual([]);
    });

    it('placeChild без плана — старая дорога placeSpawnedWindow', async () => {
      const placeChild = vi.fn(async () => null);
      const placeOld = vi.fn(async () => 2);
      const { focusByTitle } = await run({ ...BODY, headId: HEAD_ID }, { cfg: ZCFG, placeChild, placeOld });
      const { place } = focusByTitle.mock.calls[0][1];
      const w = { id: 5 };
      expect(await place(w, 'task-a', () => 0, null)).toBe(2);
      // Откат ставит окно без подъёма: bringToTop() отдал бы ребёнку фокус.
      expect(placeOld).toHaveBeenCalledWith(w, 'task-a', expect.any(Function), null, { raise: false });
      expect(focusByTitle.mock.calls[0][1].raise).toBe(false);
    });

    it('откат placeOld: фокус забрал ребёнок — возвращается прежнему окну', async () => {
      const placeChild = vi.fn(async () => null);
      const placeOld = vi.fn(async () => null);
      const focusPrev = vi.fn(() => true);
      // До spawn активно окно человека (100), после постановки — ребёнок (5).
      const activeId = vi.fn().mockReturnValueOnce(100).mockReturnValue(5);
      const log = vi.spyOn(console, 'log').mockImplementation(() => {});
      const { focusByTitle } = await run({ ...BODY, headId: HEAD_ID }, {
        cfg: ZCFG, placeChild, placeOld, activeId, focusPrev, getWindow: () => ({}),
      });
      await focusByTitle.mock.calls[0][1].place({ id: 5 }, 'task-a', () => 0, null);
      expect(focusPrev).toHaveBeenCalledWith(100);
      expect(log).toHaveBeenCalledWith('[claude-wt] session-new task-a: фокус возвращён 100');
      log.mockRestore();
    });

    // coord (Стас 07.12): под head по глубине — после restoreFocus и только
    // неактивное окно (решение coord-сессии 07.12).
    it('coord: постановка → restoreFocus → под head, по порядку', async () => {
      const calls = [];
      const placeChild = vi.fn(async () => { calls.push('place'); return { desktop: 1, focus: false, under: 7 }; });
      const focusPrev = vi.fn(() => { calls.push('restoreFocus'); return true; });
      const placeBelow = vi.fn(() => { calls.push('under'); return { ok: true }; });
      // До spawn — окно человека (100); после постановки активен coord (5),
      // после возврата фокуса — снова 100.
      const activeId = vi.fn().mockReturnValueOnce(100).mockReturnValueOnce(5).mockReturnValue(100);
      const log = vi.spyOn(console, 'log').mockImplementation(() => {});
      const { focusByTitle } = await run({ ...BODY, headId: HEAD_ID }, {
        cfg: ZCFG, placeChild, activeId, focusPrev, placeBelow, getWindow: () => ({}),
      });
      await focusByTitle.mock.calls[0][1].place({ id: 5 }, 'task-a', () => 0, null);
      expect(calls).toEqual(['place', 'restoreFocus', 'under']);
      expect(placeBelow).toHaveBeenCalledWith(5, 7);
      expect(log).toHaveBeenCalledWith('[claude-wt] session-new task-a: под head 7');
      log.mockRestore();
    });

    it('coord остался активным (фокус вернуть некуда) — вниз не кладётся, warn', async () => {
      const placeChild = vi.fn(async () => ({ desktop: 1, focus: false, under: 7 }));
      const placeBelow = vi.fn(() => ({ ok: true }));
      // prev = 0: до spawn активного окна не было, restoreFocus молчит.
      const activeId = vi.fn().mockReturnValueOnce(0).mockReturnValue(5);
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const { focusByTitle } = await run({ ...BODY, headId: HEAD_ID }, { cfg: ZCFG, placeChild, activeId, placeBelow });
      await focusByTitle.mock.calls[0][1].place({ id: 5 }, 'task-a', () => 0, null);
      expect(placeBelow).not.toHaveBeenCalled();
      expect(warn).toHaveBeenCalledWith('[claude-wt] session-new task-a: coord активен — под head 7 не кладу');
      warn.mockRestore();
    });

    it('не coord (нет under) — z-order не трогается', async () => {
      const placeChild = vi.fn(async () => ({ desktop: 1, focus: false }));
      const placeBelow = vi.fn(() => ({ ok: true }));
      const { focusByTitle } = await run({ ...BODY, headId: HEAD_ID }, { cfg: ZCFG, placeChild, placeBelow });
      await focusByTitle.mock.calls[0][1].place({ id: 5 }, 'task-a', () => 0, null);
      expect(placeBelow).not.toHaveBeenCalled();
    });

    it('под head не встало (head topmost, старый аддон) — warn с причиной, хвост не падает', async () => {
      const placeChild = vi.fn(async () => ({ desktop: 1, focus: false, under: 7 }));
      const placeBelow = vi.fn(() => ({ ok: false, reason: 'окно 7 поверх всех (topmost)' }));
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const { focusByTitle } = await run({ ...BODY, headId: HEAD_ID }, { cfg: ZCFG, placeChild, placeBelow, activeId: () => 100 });
      await expect(focusByTitle.mock.calls[0][1].place({ id: 5 }, 'task-a', () => 0, null))
        .resolves.toEqual({ desktop: 1, focus: false, under: 7 });
      expect(warn).toHaveBeenCalledWith('[claude-wt] session-new task-a: под head 7 не встало — окно 7 поверх всех (topmost)');
      warn.mockRestore();
    });

    it('placeChild бросил — тоже старая дорога, а не падение хвоста', async () => {
      const placeChild = vi.fn(async () => { throw new Error('boom'); });
      const placeOld = vi.fn(async () => null);
      const { focusByTitle } = await run({ ...BODY, headId: HEAD_ID }, { cfg: ZCFG, placeChild, placeOld });
      const { place } = focusByTitle.mock.calls[0][1];
      await expect(place({ id: 5 }, 'task-a', () => 0, null)).resolves.toBeNull();
      expect(placeOld).toHaveBeenCalled();
    });

    it('без headId и zone — хвост как раньше, без place и с фокусом', async () => {
      const activeId = vi.fn(() => 100);
      const { focusByTitle } = await run(BODY, { cfg: ZCFG, activeId });
      expect(focusByTitle.mock.calls[0][1]).not.toHaveProperty('place');
      expect(focusByTitle.mock.calls[0][1]).not.toHaveProperty('raise');
      expect(activeId).not.toHaveBeenCalled();
    });
  });

  // Spawn по проекту head: каталог под childCwdRoot, профиль от проекта head.
  describe('ребёнок вне claudeWt.projects', () => {
    const ENV_REMOTE = `exec env CCFZF_CHILD_CWD_ROOT='{childCwdRoot}' ~/bin/claude-wt-new '{cwd}' '{name}' '{sessionId}' '{promptFile}' '{permissionMode}' '{head}' '{headId}'`;
    const RCFG = mergeClaudeWtConfig({
      launchSession: { args: ['ssh', '-A', 'popstas@pc-virt.popstas.pro', '-t', ENV_REMOTE] },
      projects: [{ name: 'ExpertizeMe', cwd: '/vault', profiles: { wt: 'Expertize' } }],
      childCwdRoot: '/home/popstas/projects',
    });
    const HEAD_ID = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
    const CHILD = { ...BODY, cwd: '/home/popstas/projects/js/amnezia', headId: HEAD_ID, headCwd: '/vault', profileCwd: '/vault' };

    it('ребёнок под корнем — профиль от profileCwd и корень в команде', async () => {
      const { res, spawned } = await run(CHILD, { cfg: RCFG, liveHeadIds: () => new Set([HEAD_ID]) });
      expect(res.ok).toBe(true);
      expect(spawned[0].args).toEqual(expect.arrayContaining(['-p', 'Expertize']));
      expect(spawned[0].args.at(-1)).toContain("CCFZF_CHILD_CWD_ROOT='/home/popstas/projects'");
      expect(spawned[0].args.at(-1)).toContain("'/home/popstas/projects/js/amnezia'");
    });

    // Ревью 12.11: без {childCwdRoot} в шаблоне обёртка корень не перепроверит,
    // и симлинк под корнем, ведущий наружу, прошёл бы молча. Отказ, а не тишина.
    it('шаблон без {childCwdRoot} — 500 на втором проходе, spawn не звался', async () => {
      const old = mergeClaudeWtConfig({
        launchSession: { args: ['ssh', '-A', 'popstas@pc-virt.popstas.pro', '-t', REMOTE] },
        projects: [{ name: 'ExpertizeMe', cwd: '/vault', profiles: { wt: 'Expertize' } }],
        childCwdRoot: '/home/popstas/projects',
      });
      const { res, spawned } = await run(CHILD, { cfg: old, liveHeadIds: () => new Set([HEAD_ID]) });
      expect(res).toMatchObject({ ok: false, status: 500 });
      expect(res.reason).toContain('{childCwdRoot}');
      expect(spawned).toEqual([]);
    });

    it('старый шаблон не мешает каталогу из списка', async () => {
      const old = mergeClaudeWtConfig({
        launchSession: { args: ['ssh', '-A', 'popstas@pc-virt.popstas.pro', '-t', REMOTE] },
        projects: [{ name: 'ExpertizeMe', cwd: '/vault', profiles: { wt: 'Expertize' } }],
        childCwdRoot: '/home/popstas/projects',
      });
      const { res } = await run({ ...BODY, headId: HEAD_ID }, { cfg: old });
      expect(res.ok).toBe(true);
    });

    it('head без окна — 403 и spawn не звался', async () => {
      const { res, spawned } = await run(CHILD, { cfg: RCFG, liveHeadIds: () => new Set() });
      expect(res).toMatchObject({ ok: false, status: 403 });
      expect(spawned).toEqual([]);
    });

    it('liveHeadIds не зовётся для каталога из списка, корень обёртке не идёт', async () => {
      const liveHeadIds = vi.fn(() => new Set());
      const { res, spawned } = await run({ ...BODY, headId: HEAD_ID }, { cfg: RCFG, liveHeadIds });
      expect(res.ok).toBe(true);
      expect(liveHeadIds).not.toHaveBeenCalled();
      expect(spawned[0].args.at(-1)).toContain("CCFZF_CHILD_CWD_ROOT=''");
    });
  });
});

describe('restoreFocus', () => {
  const base = { child: 5, prev: 100, name: 'task-a' };
  const deps = over => ({
    activeId: () => 5, getWindow: () => ({}), focusPrev: vi.fn(() => true), ...over,
  });

  it('ребёнок стал активным, прежнее окно живо — фокус возвращён', () => {
    const d = deps();
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    expect(restoreFocus({ ...base, ...d })).toBe(true);
    expect(d.focusPrev).toHaveBeenCalledWith(100);
    expect(log).toHaveBeenCalledWith('[claude-wt] session-new task-a: фокус возвращён 100');
    log.mockRestore();
  });

  it('активен не ребёнок — фокус не трогается', () => {
    const d = deps({ activeId: () => 100 });
    expect(restoreFocus({ ...base, ...d })).toBe(false);
    expect(d.focusPrev).not.toHaveBeenCalled();
  });

  it('прежнее окно закрыто — фокус не трогается', () => {
    const d = deps({ getWindow: () => null });
    expect(restoreFocus({ ...base, ...d })).toBe(false);
    expect(d.focusPrev).not.toHaveBeenCalled();
  });

  it('прежнего окна не было (0) — фокус не трогается', () => {
    const d = deps();
    expect(restoreFocus({ ...base, prev: 0, ...d })).toBe(false);
    expect(d.focusPrev).not.toHaveBeenCalled();
  });

  it('ошибка окон — false, без исключения', () => {
    const d = deps({ activeId: () => { throw new Error('addon'); } });
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(restoreFocus({ ...base, ...d })).toBe(false);
    err.mockRestore();
  });
});

describe('openNewSession: ребёнок скрытого head', () => {
  const HEAD_ID = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';

  function hidden(over = {}) {
    const order = [];
    const handle = { attach: vi.fn(), drop: vi.fn() };
    const markBackground = vi.fn((id, name) => { order.push(`mark:${id}:${name}`); return handle; });
    const placeChild = vi.fn();
    const minimizeNew = vi.fn(async () => 33);
    const spawnProcess = vi.fn(() => { order.push('spawn'); return { unref() {} }; });
    return {
      order, handle, markBackground, placeChild, minimizeNew,
      deps: {
        isBackground: id => id === HEAD_ID, markBackground, placeChild, minimizeNew, spawnProcess,
        listWindows: () => [{ id: 11 }], activeId: () => 11, ...over,
      },
    };
  }

  it('получает отметку до запуска и сворачивается по hwnd, в зону не ставится', async () => {
    const h = hidden();
    const { res, focusByTitle, focusNew } = await run({ ...BODY, headId: HEAD_ID, cursor: { x: 1, y: 2 } }, h.deps);
    expect(res.ok).toBe(true);
    expect(h.order).toEqual([`mark:${ID}:task-a`, 'spawn']);
    expect(h.minimizeNew).toHaveBeenCalledWith(new Set([11]), expect.objectContaining({ prevActive: 11 }));
    expect(focusByTitle).not.toHaveBeenCalled();
    expect(focusNew).not.toHaveBeenCalled();
    expect(h.placeChild).not.toHaveBeenCalled();
    await new Promise(r => setImmediate(r));
    expect(h.handle.attach).toHaveBeenCalledWith(33);
  });

  it.each(['codex', 'agy'])('у скрытого head ждёт регистрацию %s', async agent => {
    const h = hidden();
    await run({ ...BODY, headId: HEAD_ID, agent }, h.deps);
    expect(h.markBackground).toHaveBeenCalledWith(expect.any(String), BODY.name, { pendingAgent: agent });
  });

  it('у обычного head — как раньше', async () => {
    const h = hidden({ isBackground: () => false });
    const { focusByTitle } = await run({ ...BODY, headId: HEAD_ID }, h.deps);
    expect(h.markBackground).not.toHaveBeenCalled();
    expect(h.minimizeNew).not.toHaveBeenCalled();
    expect(focusByTitle).toHaveBeenCalledWith('task-a', expect.objectContaining({ raise: false }));
  });

  const tail = () => new Promise(r => setImmediate(r));

  // Первый ход ребёнка длится секунды, а каталог children доходит до списка
  // детей с отставанием — без записи ответ «готов» горел в Answer (29.12).
  it('записан в реестр и сразу есть в childIds() — без каталога children', async () => {
    const h = hidden();
    await run({ ...BODY, headId: HEAD_ID }, h.deps);
    await tail();
    const childIds = createChildIds({ winMan: { getClaudeWtConfig: () => ({}) }, log: () => {} });
    expect(childIds()).toEqual(new Set([ID]));
    expect(readChildren()).toEqual([expect.objectContaining(
      { sessionId: ID, headId: HEAD_ID, windowId: 33, desktop: null, name: 'task-a' },
    )]);
  });

  // attach сразу проходит по кнопкам (taskbar-hide), и тот спрашивает детей.
  it('запись — раньше attach', async () => {
    const order = [];
    const h = hidden({
      markBackground: () => ({ attach: () => order.push('attach'), drop() {} }),
      recordChild: () => order.push('record'),
    });
    await run({ ...BODY, headId: HEAD_ID }, h.deps);
    await tail();
    expect(order).toEqual(['record', 'attach']);
  });

  it('окно не нашлось — ни записи, ни ошибки', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    const recordChild = vi.fn();
    const h = hidden({ minimizeNew: async () => null, recordChild });
    await run({ ...BODY, headId: HEAD_ID }, h.deps);
    await tail();
    expect(recordChild).not.toHaveBeenCalled();
    expect(h.handle.attach).not.toHaveBeenCalled();
    expect(err).not.toHaveBeenCalled();
    err.mockRestore();
  });

  it('сбой записи не мешает attach', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    const h = hidden({ recordChild: () => { throw new Error('EACCES'); } });
    await run({ ...BODY, headId: HEAD_ID }, h.deps);
    await tail();
    expect(h.handle.attach).toHaveBeenCalledWith(33);
    expect(err).toHaveBeenCalledWith(expect.stringContaining('EACCES'));
    err.mockRestore();
  });

  it('spawn бросил — отметка снята', async () => {
    const h = hidden({ spawnProcess: () => { throw new Error('ENOENT wt.exe'); } });
    const { res } = await run({ ...BODY, headId: HEAD_ID }, h.deps);
    expect(res.ok).toBe(false);
    expect(h.handle.drop).toHaveBeenCalled();
  });
});

describe('openNewSession: скрытый старт WezTerm', () => {
  const HEAD_ID = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';

  it.each([
    ['WezTerm', {}, { detached: true, stdio: 'ignore', windowsHide: true }, 77],
    ['backgroundHiddenStart: false', { backgroundHiddenStart: false }, { detached: true, stdio: 'ignore' }, undefined],
    ['Windows Terminal', { terminal: 'wt' }, { detached: true, stdio: 'ignore' }, undefined],
  ])('%s', async (_, over, options, pid) => {
    const spawnProcess = vi.fn(() => ({ pid: 77, unref() {} }));
    const minimizeNew = vi.fn(async () => 33);
    await run({ ...BODY, headId: HEAD_ID }, {
      cfg: mergeClaudeWtConfig({ ...cfg, terminal: 'wez', terminals: { wez: { command: 'wezterm-gui.exe', args: ['start', '--'] } }, ...over }),
      isBackground: () => true,
      markBackground: () => ({ attach() {}, drop() {} }),
      spawnProcess,
      minimizeNew,
      activeId: () => 11,
    });
    expect(spawnProcess.mock.calls[0][2]).toEqual(options);
    expect(minimizeNew.mock.calls[0][1].pid).toBe(pid);
  });
});
