import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// Настоящие службы на настоящих периодах и одно правило: после запуска их тики
// не читают сетевой каталог синхронно. Подменены только окна и конфиг.
const world = vi.hoisted(() => ({ cfg: {}, titles: {}, slots: {} }));
const WEZ = 'wezterm-gui.exe';
const win = (id) => ({
  id: Number(id), path: WEZ, processId: 42,
  getTitle: () => `✳ ${world.titles[id]}`,
  getBounds: () => ({ x: 0, y: 0, width: 800, height: 600 }),
});
vi.mock('../windows.js', () => ({ getWindows: () => Object.keys(world.titles).map(win) }));
vi.mock('../monitors.js', () => ({ getMons: () => [] }));
vi.mock('../claude-wt/index.js', () => ({ getClaudeWtConfig: () => world.cfg, isTerminalWindow: () => true }));
vi.mock('../claude-wt/state.js', () => ({ readState: () => ({ slots: world.slots }) }));

const view = await import('../claude-wt/view.js');
const { startNetReads, keepMsFor } = await import('../claude-wt/net-reads.js');
const { loadProgress } = await import('../claude-wt/progress.js');
const { startTaskbarState, TASKBAR_INTERVAL_MS } = await import('./taskbar.js');
const { startWindowIcons } = await import('./window-icons.js');
const { startBellChildren } = await import('./bell-children.js');
const { startTaskbarHide } = await import('./taskbar-hide.js');
const { startDaemonWatchdog } = await import('./daemon-watchdog.js');
const { createDock } = await import('../claude-wt/dock/slots.js');
const { createAnswers } = await import('../claude-wt/dock/answers.js');
const { createChildIds } = await import('../claude-wt/child-ids.js');
const { createHaExport } = await import('../claude-wt/ha/export.js');
const { claudeWtHealth, mergeClaudeWtConfig } = await import('../claude-wt/daemon-helpers.js');

const SYNC = ['statSync', 'readFileSync', 'openSync', 'readdirSync', 'existsSync', 'lstatSync', 'accessSync'];
const real = Object.fromEntries(SYNC.map((name) => [name, fs[name]]));
const START = 1_700_000_000_000;

let root;
let syncCalls;
let asyncCalls;
let asyncOps;
let hang;
let stops;

const file = (...parts) => path.join(root, ...parts);
const inNet = (target) => String(target).startsWith(root);
const nowSec = () => Math.floor(Date.now() / 1000);

function write(name, data, mtimeMs = Date.now()) {
  fs.mkdirSync(path.dirname(file(name)), { recursive: true });
  fs.writeFileSync(file(name), JSON.stringify(data));
  fs.utimesSync(file(name), mtimeMs / 1000, mtimeMs / 1000);
}
const writeState = (id, state, mtimeMs) => (
  write(`progress/${id}.state.json`, { state, event: 'stop', updated: nowSec() }, mtimeMs));

beforeEach(() => {
  vi.useFakeTimers({ now: START });
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-wt-ticks-'));
  syncCalls = [];
  asyncCalls = [];
  asyncOps = [];
  hang = () => false;
  stops = [];
  world.titles = { 1: 'one', 2: 'two', 3: 'bare' };
  world.slots = { one: { titles: ['one'], focusedAt: 1 }, two: { titles: ['two'], focusedAt: 1 }, bare: {} };
  world.cfg = mergeClaudeWtConfig({
    enabled: true, statePath: 'local', sessionsFile: file('dump.json'),
    progressDir: file('progress'), windowsFile: file('windows.json'),
  });
  const session = (id) => ({ id, title: id, cwd: `/x/${id}`, live: true, mtime: 1, activityAt: 1 });
  write('dump.json', { sessions: ['one', 'two', 'bare'].map(session) });
  writeState('one', 'review');
  writeState('two', 'active');
  write('progress/one.meta.json', { started: 5 });
  write('.ccfzf/children/two.json', {});
  write('.ccfzf/heads/one.json', {});
  write('windows.json', { host: 'demo', pid: 42, generated: nowSec() });

  for (const name of SYNC) {
    vi.spyOn(fs, name).mockImplementation((...args) => {
      if (inNet(args[0])) syncCalls.push(`${name} ${path.relative(root, String(args[0]))}`);
      return real[name](...args);
    });
  }
  // Фон читает те же файлы, но без потоков: под подменными таймерами их не
  // дождаться. `hang` подвешивает чтение выбранного файла.
  const background = (name, run) => vi.spyOn(fs.promises, name).mockImplementation((target, ...rest) => {
    asyncCalls.push(path.relative(root, String(target)));
    asyncOps.push(`${name} ${path.relative(root, String(target))}`);
    if (hang(String(target))) return new Promise(() => {});
    return new Promise((resolve) => { resolve(run(target, ...rest)); });
  });
  background('stat', (f) => real.statSync(f));
  background('readFile', (f) => real.readFileSync(f, 'utf8'));
  background('readdir', (f) => real.readdirSync(f));
  background('open', async (f) => ({ readFile: async () => real.readFileSync(f, 'utf8'), close: async () => {} }));
});

afterEach(() => {
  stops.reverse().forEach((stop) => stop());
  vi.restoreAllMocks();
  vi.useRealTimers();
  fs.rmSync(root, { recursive: true, force: true });
});

function startAll({ background = true, board = true, config = {} } = {}) {
  const logs = [];
  const log = (msg, level = 'info') => logs.push(`${level}: ${msg}`);
  const yes = () => true;
  const winMan = {
    ...view,
    getClaudeWtConfig: () => world.cfg,
    claudeWtHealth,
    isTerminalWindow: yes,
    hasTaskbarControl: yes, hasWindowIconControl: yes, hasOverlayIconControl: yes, hasTabControl: yes,
    getVisibleWindowIds: () => Object.keys(world.titles).map(Number),
    getWindowById: win,
    getActiveWindowId: () => 1,
    getTaskbarWindow: () => 7,
    setTaskbarProgress: vi.fn(yes), flashWindow: vi.fn(yes), setWindowIcon: vi.fn(yes), setOverlayIcon: vi.fn(yes),
    addTab: vi.fn(yes), deleteTab: vi.fn(yes),
  };
  for (const name of ['claudeWtWindowAgents', 'claudeWtHeadIds', 'claudeWtSessions', 'claudeWtWindowChoices']) {
    winMan[name] = vi.fn(view[name]);
  }
  const full = { base: 'demo', homeassistant: { slots: 2 }, streamdock: { slots: 3, openOnly: true }, ...config };
  if (background) stops.push(startNetReads({ log, keepMs: keepMsFor(full) }).stop);

  stops.push(startTaskbarState({ winMan, log }).stop);
  // Явная отметка hide: без неё и без набора пикера служба сеть не трогает.
  const marks = {
    ids: () => ['two'], get: (id) => (id === 'two' ? { mode: 'hide', hwnd: 2 } : null),
    set() {}, patch() {}, setAtOf: () => NaN,
  };
  stops.push(startTaskbarHide({ winMan, log, store: marks }).stop);
  stops.push(startWindowIcons({ winMan, log, publishIcons: () => {} }).stop);
  const bell = vi.fn();
  stops.push(startBellChildren({
    winMan, log, readRegistry: () => [], write: bell, remove: () => {}, file: 'local',
  }).stop);
  const publish = vi.fn();
  const ha = createHaExport({ winMan, publish, log, config: full });
  ha.start();
  stops.push(ha.stop);
  stops.push(startDaemonWatchdog({ winMan, log, hostname: 'demo', kill: vi.fn() }).stop);

  const frames = [];
  if (board) {
    const dock = createDock({
      winMan, config: full, log,
      childIds: createChildIds({ winMan, log, readRegistry: () => [] }),
    });
    const answers = createAnswers({ winMan, wezterm: {}, log });
    const poll = setInterval(() => frames.push([dock.frame(), answers.frame()]), 2000);
    stops.push(() => clearInterval(poll));
  }
  return { winMan, logs, publish, bell, frames };
}

const run = (ms) => vi.advanceTimersByTimeAsync(ms);
const beat = (ms) => {
  // Демон жив: файл трекера переписывается.
  write('windows.json', { host: 'demo', pid: 42, generated: nowSec() });
  return run(ms);
};

describe('тики службы не читают сеть синхронно', () => {
  const problems = (logs) => logs.filter((l) => /^(warn|error)/.test(l));

  it('все потребители, два с лишним минуты, в том числе те, кто спрашивает раз в 15 с и в 30 с', async () => {
    const { winMan, publish, bell, frames, logs } = startAll();
    await run(5000);
    expect(syncCalls.length).toBeGreaterThan(0);
    for (const spy of [winMan.claudeWtHeadIds, winMan.claudeWtSessions, winMan.claudeWtWindowAgents, publish]) spy.mockClear();
    syncCalls.length = 0;
    asyncCalls.length = 0;
    frames.length = 0;
    for (let i = 0; i < 5; i += 1) await beat(25_000);

    expect(syncCalls).toEqual([]);
    // Проверка что-то значит, только если все тики работали и читал фон.
    expect(winMan.claudeWtHeadIds.mock.calls.length).toBeGreaterThanOrEqual(14);
    expect(winMan.claudeWtWindowAgents.mock.calls.length).toBeGreaterThanOrEqual(80);
    expect(winMan.claudeWtWindowChoices).toHaveBeenCalled();
    expect(winMan.claudeWtSessions.mock.results.every((r) => r.value.sessions.filter((s) => s.open).length === 3)).toBe(true);
    expect(winMan.deleteTab).toHaveBeenCalled();
    expect(publish).toHaveBeenCalled();
    expect(bell.mock.calls.at(-1)[1]).toContain('two');
    expect(frames.length).toBeGreaterThanOrEqual(60);
    expect(new Set(asyncCalls)).toEqual(new Set([
      'dump.json', 'windows.json', 'progress/one.state.json', 'progress/two.state.json', 'progress/bare.state.json',
      'progress/one.meta.json', 'progress/two.meta.json', 'progress/bare.meta.json',
      // Выученные скиллы доски (`dock-skills.json`): только пока доска просит кадр.
      'progress/dock-skills.json',
      path.join('.ccfzf', 'children'), path.join('.ccfzf', 'heads'),
    ]));
    expect(problems(logs)).toEqual([]);
  });

  it('без доски: память держится не только на её опросе', async () => {
    const { winMan, logs } = startAll({ board: false });
    await run(5000);
    syncCalls.length = 0;
    winMan.claudeWtHeadIds.mockClear();
    for (let i = 0; i < 5; i += 1) await beat(25_000);
    expect(syncCalls).toEqual([]);
    expect(winMan.claudeWtHeadIds.mock.calls.length).toBeGreaterThanOrEqual(14);
    expect(problems(logs)).toEqual([]);
  });

  it('интервал HA больше минуты: срок памяти растёт вместе с ним', async () => {
    const { winMan } = startAll({ board: false, config: { homeassistant: { slots: 2, interval: 120 } } });
    await run(5000);
    syncCalls.length = 0;
    winMan.claudeWtSessions.mockClear();
    for (let i = 0; i < 25; i += 1) await beat(25_000);
    expect(winMan.claudeWtSessions).toHaveBeenCalledTimes(5);
    expect(syncCalls).toEqual([]);
  });

  it('без фона те же тики читают синхронно, как раньше', async () => {
    startAll({ background: false });
    await run(5000);
    syncCalls.length = 0;
    await beat(30_000);
    expect(syncCalls.length).toBeGreaterThan(0);
    expect(asyncCalls).toEqual([]);
  });

  it('зависшее чтение не останавливает ни тики, ни остальные файлы', async () => {
    const { winMan, frames, logs } = startAll();
    await run(5000);
    hang = (f) => f.endsWith('two.state.json');
    syncCalls.length = 0;
    frames.length = 0;
    winMan.claudeWtWindowAgents.mockClear();
    for (let i = 0; i < 4; i += 1) await beat(25_000);
    writeState('one', 'question');
    writeState('two', 'question');
    await run(TASKBAR_INTERVAL_MS + 1500);

    expect(syncCalls).toEqual([]);
    expect(frames.length).toBeGreaterThanOrEqual(50);
    const stateOf = (id) => winMan.claudeWtWindowAgents.mock.results
      .flatMap((r) => r.value).filter((a) => a.sessionId === id).at(-1).agentState;
    expect(stateOf('one')).toBe('question');
    expect(stateOf('two')).toBe('active');
    expect(problems(logs).filter((l) => l.includes('two.state.json'))).toHaveLength(1);
  });

  it('окна закрыты и никто не спрашивает — чтения состояний прекращаются', async () => {
    startAll({ board: false, config: { homeassistant: { enabled: false } } });
    await run(5000);
    world.titles = {};
    await run(70_000);
    asyncCalls.length = 0;
    await beat(60_000);
    expect(asyncCalls.filter((f) => f !== 'windows.json')).toEqual([]);
  });
});

describe('обращения к сети за минуту при 10 окнах', () => {
  /** `stat progress/w3.state.json` → `state stat`: вид файла и операция. */
  function count(calls) {
    const out = {};
    for (const call of calls) {
      const [op, name] = call.split(' ');
      const kind = name.match(/(state|meta)\.json$/)?.[1] ?? path.basename(name, '.json');
      const key = `${kind} ${op.replace('Sync', '')}`;
      out[key] = (out[key] ?? 0) + 1;
    }
    return out;
  }

  /**
   * `keptUpdated` — хук сохранил прежний `updated`, а mtime новее: так у
   * простаивающих сессий, и каждое чтение повторяется через r+.
   */
  async function minute({ keptUpdated, background = true }) {
    const ids = ['one', 'two', ...Array.from({ length: 8 }, (_, i) => `w${i}`)];
    world.titles = Object.fromEntries(ids.map((id, i) => [i + 1, id]));
    world.slots = Object.fromEntries(ids.map((id) => [id, { titles: [id], focusedAt: 1 }]));
    write('dump.json', {
      sessions: ids.map((id) => ({ id, title: id, cwd: `/x/${id}`, live: true, mtime: 1, activityAt: 1 })),
    });
    for (const id of ids) {
      writeState(id, 'idle', Date.now() + (keptUpdated ? 60_000 : 0));
      write(`progress/${id}.meta.json`, { started: 5 });
    }
    startAll({ background });
    await run(30_000);
    write('windows.json', { host: 'demo', pid: 42, generated: nowSec() });
    asyncOps.length = 0;
    syncCalls.length = 0;
    await run(60_000);
    return count(background ? asyncOps : syncCalls);
  }

  const REST = {
    'meta stat': 200, 'meta readFile': 200,
    'dump stat': 60, 'dump open': expect.any(Number), 'dump readFile': expect.any(Number),
    'children readdir': 12, 'heads readdir': 12, 'windows readFile': 2,
    // Выученные скиллы доски: раз в 30 с, открытием `r+` мимо кеша SMB.
    'dock-skills open': 2,
  };

  it('состояния и дамп — раз в секунду, мета — раз в 3 с, каталоги — раз в 5 с', async () => {
    const got = await minute({ keptUpdated: false });
    expect(got).toEqual({ 'state stat': 600, 'state readFile': 300, ...REST });
    expect(got['dump readFile']).toBeLessThanOrEqual(5);
    expect(got['dump open']).toBe(got['dump readFile']);
    expect(syncCalls).toEqual([]);
  });

  it('у простаивающих сессий добавляется только второе чтение состояния через r+', async () => {
    expect(await minute({ keptUpdated: true }))
      .toEqual({ 'state stat': 600, 'state readFile': 300, 'state open': 300, ...REST });
  });
});

describe('свежесть', () => {
  /**
   * Через сколько мс после записи опрос с периодом `period` увидит новое
   * состояние: худший случай по разным моментам записи.
   */
  async function worstDelay({ background, period, honestMtime }) {
    let worst = 0;
    for (let offset = 0; offset < 6000; offset += 370) {
      const net = background ? startNetReads({ log: () => {} }) : null;
      // Свой каталог на каждый прогон: общий кеш синхронного пути не мешает.
      const dir = file(`fresh-${background}-${period}-${honestMtime}-${offset}`);
      const put = (state, mtimeMs) => write(
        `${path.basename(dir)}/s.state.json`, { state, updated: nowSec() }, mtimeMs,
      );
      const startedAt = Date.now();
      put('active', startedAt);
      let seenAt = null;
      const poll = () => {
        if (seenAt === null && loadProgress(dir, ['s']).s?.state === 'review') seenAt = Date.now();
      };
      poll();
      const timer = setInterval(poll, period);
      await run(20_000 + offset);
      const changedAt = Date.now();
      put('review', honestMtime ? changedAt : startedAt);
      await run(15_000);
      clearInterval(timer);
      net?.stop();
      expect(seenAt).not.toBe(null);
      worst = Math.max(worst, seenAt - changedAt);
    }
    return worst;
  }

  it('SMB отдаёт прежний mtime: не позже, чем сейчас, на периоде панели задач', async () => {
    const setup = { period: TASKBAR_INTERVAL_MS, honestMtime: false };
    const now = await worstDelay({ ...setup, background: false });
    expect(await worstDelay({ ...setup, background: true })).toBeLessThanOrEqual(now);
  });

  it('SMB отдаёт прежний mtime: любой опрос видит новое не позже срока в 3 с', async () => {
    expect(await worstDelay({ period: 100, honestMtime: false, background: true })).toBeLessThanOrEqual(3000);
  });

  it('mtime честный: к нынешней задержке добавляется не больше одного прохода', async () => {
    for (const period of [2000, TASKBAR_INTERVAL_MS, 4000]) {
      expect(await worstDelay({ period, honestMtime: true, background: true })).toBeLessThanOrEqual(period + 1000);
    }
  });
});
