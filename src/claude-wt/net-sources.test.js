import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { startNetReads, netReads } from './net-reads.js';
import { loadProgress, createProgressReader } from './progress.js';
import { loadMeta } from './meta.js';
import {
  loadSessionIndexFor, loadSessionSourcesFor, loadShellSessionsFor, invalidateSessionIndex,
} from './sessions.js';
import { claudeWtHeadIds } from './view.js';
import { createChildIds, CHILD_IDS_REFRESH_MS } from './child-ids.js';

// Сетевые источники при включённом фоне. Файлы настоящие и читаются настоящим
// fs.promises, а проходы тест запускает сам: таймер подменён.
vi.mock('../windows.js', () => ({ getWindows: () => [] }));
vi.mock('../monitors.js', () => ({ getMons: () => [] }));
vi.mock('./index.js', () => ({ getClaudeWtConfig: () => ({}), isTerminalWindow: () => true }));

const SYNC = ['statSync', 'readFileSync', 'openSync', 'readdirSync', 'existsSync'];
const T = 1_700_000_000;
// Мест для одновременных чтений у хранилища. Задано явно: барьер в refresh()
// занимает их все, и число у них должно быть одно.
const LIMIT = 3;

let dir;
let net;
let pass;
let clock;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-wt-net-'));
  clock = T * 1000;
  vi.spyOn(Date, 'now').mockImplementation(() => clock);
  net = startNetReads({
    log: () => {}, now: () => clock, clearIntervalFn: () => {}, limit: LIMIT,
    setIntervalFn: (fn) => { pass = fn; },
  });
});

afterEach(() => {
  net.stop();
  vi.restoreAllMocks();
  fs.rmSync(dir, { recursive: true, force: true });
});

/**
 * Проход фона и ожидание всех его чтений. Барьер — LIMIT разовых чтений,
 * которые держат свои места, пока не займут все разом. Очередь общая и идёт
 * по порядку, а место освобождается только с концом чтения, так что в этот
 * момент всё, что встало в очередь раньше, уже дочитано и применено. Без
 * настоящих часов: прежнее «подождать 20 мс» под нагрузкой не успевало.
 */
async function refresh(ms = 1000) {
  clock += ms;
  pass();
  let started = 0;
  let allIn;
  const full = new Promise((resolve) => { allIn = resolve; });
  await Promise.all(Array.from({ length: LIMIT }, () => netReads().once('конец', async () => {
    started += 1;
    if (started === LIMIT) allIn();
    await full;
  })));
}

/** Проходы до чтения меты (раз в 3 с) и каталогов (раз в 5 с). */
async function refreshAll(passes) {
  for (let i = 0; i < passes; i += 1) await refresh();
}

/** Что из синхронного чтения делает `fn` с файлами теста. */
function syncCalls(fn) {
  const spies = SYNC.map((name) => [name, vi.spyOn(fs, name)]);
  fn();
  const calls = spies.flatMap(([name, spy]) => spy.mock.calls
    .filter(([file]) => String(file).startsWith(dir))
    .map(([file]) => `${name} ${path.basename(String(file))}`));
  for (const [, spy] of spies) spy.mockRestore();
  return calls;
}

function put(name, data, mtimeSec = T) {
  const file = path.join(dir, name);
  fs.writeFileSync(file, typeof data === 'string' ? data : JSON.stringify(data));
  fs.utimesSync(file, mtimeSec, mtimeSec);
  return file;
}
const putState = (id, state, updated = T) => put(`${id}.state.json`, { state, updated }, updated);

describe('состояния и мета', () => {
  it('первое чтение синхронное, дальше из памяти, а новое приносит фон', async () => {
    putState('a', 'active');
    put('a.meta.json', { started: 5 });
    expect(loadProgress(dir, ['a']).a.state).toBe('active');
    expect(loadMeta(dir, ['a']).a.started).toBe(5);
    putState('a', 'review', T + 1);
    put('a.meta.json', { started: 6 }, T + 1);
    expect(syncCalls(() => {
      expect(loadProgress(dir, ['a']).a.state).toBe('active');
      expect(loadMeta(dir, ['a']).a.started).toBe(5);
    })).toEqual([]);
    await refresh();
    expect(syncCalls(() => {
      expect(loadProgress(dir, ['a']).a.state).toBe('review');
      // Мета читается раз в 3 с, состояние — раз в секунду.
      expect(loadMeta(dir, ['a']).a.started).toBe(5);
    })).toEqual([]);
    await refreshAll(2);
    expect(syncCalls(() => expect(loadMeta(dir, ['a']).a.started).toBe(6))).toEqual([]);
  });

  it('сессия без файлов второй раз синхронно не читается, появившийся файл виден', async () => {
    expect(loadProgress(dir, ['нет'])).toEqual({});
    expect(loadMeta(dir, ['нет'])).toEqual({});
    await refresh();
    expect(syncCalls(() => {
      expect(loadProgress(dir, ['нет'])).toEqual({});
      expect(loadMeta(dir, ['нет'])).toEqual({});
    })).toEqual([]);
    putState('нет', 'idle');
    await refresh();
    expect(loadProgress(dir, ['нет'])['нет'].state).toBe('idle');
    fs.rmSync(path.join(dir, 'нет.state.json'));
    await refresh();
    expect(loadProgress(dir, ['нет'])).toEqual({});
  });

  it('вызовы с разными наборами id не выбрасывают чужие записи', () => {
    for (const id of ['a', 'b']) {
      putState(id, 'idle');
      put(`${id}.meta.json`, { started: 5 });
    }
    loadProgress(dir, ['a', 'b']);
    loadMeta(dir, ['a', 'b']);
    loadProgress(dir, ['a']);
    loadMeta(dir, ['a']);
    expect(syncCalls(() => {
      loadProgress(dir, ['a', 'b']);
      loadMeta(dir, ['a', 'b']);
    })).toEqual([]);
  });

  it('содержимое при прежнем mtime перечитывается не позже срока в 3 с', async () => {
    putState('a', 'active');
    put('a.meta.json', { started: 5 });
    loadProgress(dir, ['a']);
    loadMeta(dir, ['a']);
    putState('a', 'question');
    put('a.meta.json', { started: 6 });
    await refresh();
    expect(loadProgress(dir, ['a']).a.state).toBe('active');
    await refresh();
    expect(loadProgress(dir, ['a']).a.state).toBe('question');
    expect(loadMeta(dir, ['a']).a.started).toBe(5);
    await refresh();
    expect(loadMeta(dir, ['a']).a.started).toBe(6);
  });

  it('устаревшее содержимое при свежем mtime фон перечитывает через r+', async () => {
    const file = putState('a', 'active', T - 100);
    loadProgress(dir, ['a']);
    put('a.state.json', { state: 'idle', updated: T }, T);
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(fs.promises, 'readFile').mockResolvedValue(JSON.stringify({ state: 'active', updated: T - 100 }));
    const open = vi.spyOn(fs.promises, 'open');
    await refresh();
    expect(open).toHaveBeenCalledWith(file, 'r+');
    expect(loadProgress(dir, ['a']).a.state).toBe('idle');
  });

  it('разовый полный список читается мимо хранилища: опрашивать его незачем', async () => {
    putState('a', 'active');
    put('a.meta.json', { started: 5 });
    expect(loadProgress(dir, ['a'], clock, { oneOff: true }).a.state).toBe('active');
    expect(loadMeta(dir, ['a'], clock, { oneOff: true }).a.started).toBe(5);
    const stat = vi.spyOn(fs.promises, 'stat');
    await refresh();
    expect(stat).not.toHaveBeenCalled();
  });
});

describe('кнопки ответов', () => {
  it('хранилище общее, но залипшую active видят только они', () => {
    putState('a', 'active', T);
    const later = (T + 86_400) * 1000;
    expect(loadProgress(dir, ['a'], later).a.state).toBe('idle');
    const reader = createProgressReader();
    expect(syncCalls(() => expect(reader.read(dir, 'a').state).toBe('active'))).toEqual([]);
    expect(reader.read(dir, 'a', { fresh: true }).state).toBe('active');
    expect(loadProgress(dir, ['a'], later).a.state).toBe('idle');
  });

  it('fresh читает синхронно через r+, и его результат сразу видят все', () => {
    putState('a', 'review');
    const reader = createProgressReader();
    expect(reader.read(dir, 'a').state).toBe('review');
    putState('a', 'active');
    expect(reader.read(dir, 'a').state).toBe('review');
    expect(syncCalls(() => {
      expect(reader.read(dir, 'a', { fresh: true }).state).toBe('active');
    })).toContain('openSync a.state.json');
    expect(syncCalls(() => {
      expect(reader.read(dir, 'a').state).toBe('active');
      expect(loadProgress(dir, ['a']).a.state).toBe('active');
    })).toEqual([]);
  });

  it('фоновое чтение, начатое до fresh и законченное после, его не заменяет', async () => {
    putState('a', 'review');
    const reader = createProgressReader();
    reader.read(dir, 'a');
    const old = fs.readFileSync(path.join(dir, 'a.state.json'), 'utf8');
    let finish;
    const read = vi.spyOn(fs.promises, 'readFile')
      .mockReturnValueOnce(new Promise((resolve) => { finish = () => resolve(old); }));
    putState('a', 'review', T + 1);
    clock += 1000;
    pass();
    await vi.waitFor(() => expect(read).toHaveBeenCalled());

    putState('a', 'active', T + 2);
    expect(reader.read(dir, 'a', { fresh: true }).state).toBe('active');
    finish();
    await refresh(0);
    expect(reader.read(dir, 'a').state).toBe('active');
  });

  it('fresh не открылся — отказ, прежнюю запись ближайший проход перечитывает заново', async () => {
    putState('a', 'review');
    const reader = createProgressReader();
    reader.read(dir, 'a');
    vi.spyOn(fs, 'openSync').mockImplementationOnce(() => { throw new Error('EACCES'); });
    expect(reader.read(dir, 'a', { fresh: true })).toBe(null);
    expect(syncCalls(() => expect(reader.read(dir, 'a').state).toBe('review'))).toEqual([]);
    // mtime прежний: без недоверия проход оставил бы старую запись.
    putState('a', 'active');
    await refresh();
    expect(reader.read(dir, 'a').state).toBe('active');
  });
});

describe('дамп сессий', () => {
  const dump = (title, over = {}) => ({
    sessions: [{ id: title, title, cwd: '/x', live: true, mtime: 1, activityAt: 1, ...over }],
  });
  const cfg = () => ({ sessionsFile: path.join(dir, 'dump.json'), progressDir: dir });

  it('первое чтение синхронное, дальше из памяти, новое приносит фон', async () => {
    put('dump.json', dump('one'));
    expect(Object.keys(loadSessionIndexFor(cfg()))).toEqual(['one']);
    put('dump.json', dump('two', { shell: true }), T + 1);
    await refresh();
    expect(syncCalls(() => {
      expect(Object.keys(loadSessionSourcesFor(cfg()).index)).toEqual(['two']);
      expect([...loadShellSessionsFor(cfg())]).toEqual(['two']);
    })).toEqual([]);
  });

  it('дамп без activityAt: отметки хуков тоже собирает фон, тёзку выигрывает свежая', async () => {
    const twins = (over) => ({
      sessions: ['x', 'y'].map((id) => ({ id, title: 'twin', cwd: '/x', live: false, mtime: 1, ...over })),
    });
    put('dump.json', twins());
    putState('x', 'idle', T);
    putState('y', 'idle', T - 50);
    expect(loadSessionIndexFor(cfg()).twin.id).toBe('x');
    putState('y', 'active', T + 50);
    const spies = SYNC.map((name) => vi.spyOn(fs, name));
    await refresh(16_000);
    for (const spy of spies) expect(spy.mock.calls.filter(([f]) => String(f).startsWith(dir))).toEqual([]);
    expect(loadSessionIndexFor(cfg()).twin.id).toBe('y');
  });

  it('содержимое при прежнем mtime перечитывается не позже 15 с, и не на каждом проходе', async () => {
    put('dump.json', dump('one'));
    loadSessionIndexFor(cfg());
    // Отметка каталога уходит из ключа кеша после первого чтения.
    await refresh();
    put('dump.json', dump('two'));
    const read = vi.spyOn(fs.promises, 'readFile');
    for (let i = 0; i < 12; i += 1) await refresh();
    expect(read).not.toHaveBeenCalled();
    for (let i = 0; i < 2; i += 1) await refresh();
    expect(Object.keys(loadSessionIndexFor(cfg()))).toEqual(['two']);
  });

  it('дамп пропал — прежний индекс, битый — пустой, как и без фона', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const file = put('dump.json', dump('one'));
    loadSessionIndexFor(cfg());
    fs.rmSync(file);
    await refresh();
    expect(Object.keys(loadSessionIndexFor(cfg()))).toEqual(['one']);
    put('dump.json', '{ не json', T + 5);
    await refresh();
    expect(loadSessionIndexFor(cfg())).toEqual({});
  });

  it('дампа не было с самого начала — второй раз синхронно не читается', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(loadSessionIndexFor(cfg())).toEqual({});
    await refresh();
    expect(syncCalls(() => expect(loadSessionIndexFor(cfg())).toEqual({}))).toEqual([]);
  });

  it('invalidateSessionIndex и здесь заставляет перечитать дамп', () => {
    put('dump.json', dump('one'));
    loadSessionIndexFor(cfg());
    put('dump.json', dump('two'));
    invalidateSessionIndex();
    expect(Object.keys(loadSessionIndexFor(cfg()))).toEqual(['two']);
  });
});

describe('каталоги children и heads', () => {
  const heads = () => path.join(dir, '.ccfzf', 'heads');
  const children = () => path.join(dir, '.ccfzf', 'children');
  beforeEach(() => {
    for (const d of [heads(), children()]) {
      fs.mkdirSync(d, { recursive: true });
      fs.writeFileSync(path.join(d, 'one.json'), '{}');
    }
  });

  it('первый список синхронный, дальше из памяти, новый файл приносит фон', async () => {
    expect([...claudeWtHeadIds(heads())]).toEqual(['one']);
    fs.writeFileSync(path.join(heads(), 'two.json'), '{}');
    await refreshAll(4);
    expect([...claudeWtHeadIds(heads())]).toEqual(['one']);
    await refresh();
    expect(syncCalls(() => expect([...claudeWtHeadIds(heads())]).toEqual(['one', 'two']))).toEqual([]);
  });

  it('один каталог, у каждого потребителя своё правило сбоя, повторных синхронных чтений нет', async () => {
    const t = { now: clock };
    const log = vi.fn();
    const childIds = createChildIds({
      winMan: { getClaudeWtConfig: () => ({ sessionsFile: path.join(dir, 'dump.json') }) },
      log, readRegistry: () => [], now: () => t.now,
    });
    expect([...childIds()]).toEqual(['one']);
    expect([...claudeWtHeadIds(children())]).toEqual(['one']);

    fs.rmSync(children(), { recursive: true });
    await refreshAll(5);
    t.now += CHILD_IDS_REFRESH_MS;
    expect(syncCalls(() => {
      // Доска держит прежний список, а звонок видит пустой: так было и без фона.
      expect([...childIds()]).toEqual(['one']);
      expect([...claudeWtHeadIds(children())]).toEqual([]);
    })).toEqual([]);
    expect(log).toHaveBeenCalledTimes(1);
  });
});
