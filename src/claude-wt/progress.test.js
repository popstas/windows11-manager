import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadProgress, createProgressReader } from './progress.js';

const ID = 'e8afde49-4254-4c64-970e-46c05bf5d516';

let dir;

function write(state, mtimeSec) {
  const file = path.join(dir, `${ID}.state.json`);
  fs.writeFileSync(file, JSON.stringify({ state, updated: 1, event: 'attention' }));
  // Отметка задаётся руками: весь смысл проверки в том, что содержимое
  // сменилось, а mtime остался прежним.
  if (mtimeSec !== undefined) fs.utimesSync(file, mtimeSec, mtimeSec);
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-wt-progress-'));
});

afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('loadProgress', () => {
  it('reads the state the hook wrote', () => {
    write('active');
    expect(loadProgress(dir, [ID], 1000)[ID]?.state).toBe('active');
  });

  it('serves the cached value while the entry is fresh', () => {
    write('active', 1000);
    expect(loadProgress(dir, [ID], 1000)[ID]?.state).toBe('active');
    write('question', 1000);
    expect(loadProgress(dir, [ID], 1500)[ID]?.state).toBe('active');
  });

  // Ради этого случая у записи и появился срок годности. На сетевом диске
  // statSync() может минутами отдавать долгоживущему процессу прежний mtime
  // (замерено на V: 2026-08-02), и кэш, который верит одному только mtime,
  // показывает работающего агента там, где он уже спрашивает разрешение.
  it('re-reads a file whose mtime did not move but whose content did', () => {
    write('active', 1000);
    expect(loadProgress(dir, [ID], 1000)[ID]?.state).toBe('active');
    write('question', 1000);
    expect(loadProgress(dir, [ID], 9000)[ID]?.state).toBe('question');
  });

  it('says nothing about a session with no hook installed', () => {
    expect(loadProgress(dir, ['no-such-session'], 1000)).toEqual({});
  });

  // Случай 2026-11-15 (└picker-term): хук записал idle, mtime на V: свежий, а
  // чтение по пути отдаёт прежний active из кэша клиента SMB. Без перечитывания
  // через r+ служба держала зелёную кнопку WezTerm минутами.
  it('content older than the file mtime is re-read past the client cache', () => {
    const file = path.join(dir, `${ID}.state.json`);
    fs.writeFileSync(file, JSON.stringify({ state: 'idle', updated: 2000, event: 'attention' }));
    fs.utimesSync(file, 2000, 2000);
    const stale = JSON.stringify({ state: 'active', updated: 1500, event: 'tool-start' });
    const real = fs.readFileSync;
    vi.spyOn(fs, 'readFileSync').mockImplementation((target, ...rest) => (
      typeof target === 'string' ? stale : real(target, ...rest)));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(loadProgress(dir, [ID], 1000)[ID]?.state).toBe('idle');
    expect(warn).toHaveBeenCalledOnce();
  });

  it('an honest file is read once, without the r+ detour', () => {
    const file = path.join(dir, `${ID}.state.json`);
    fs.writeFileSync(file, JSON.stringify({ state: 'active', updated: 2000 }));
    fs.utimesSync(file, 2000, 2000);
    const open = vi.spyOn(fs, 'openSync');
    expect(loadProgress(dir, [ID], 1000)[ID]?.state).toBe('active');
    expect(open).not.toHaveBeenCalled();
  });
});

describe('залипшая active', () => {
  const UPDATED = 100_000;
  const put = (over = {}) => {
    const file = path.join(dir, `${ID}.state.json`);
    fs.writeFileSync(file, JSON.stringify({ state: 'active', updated: UPDATED, event: 'tool-start', ...over }));
    fs.utimesSync(file, UPDATED, UPDATED);
  };
  const at = (age) => (UPDATED + age) * 1000;

  it('loadProgress отдаёт её как idle, updated и event прежние', () => {
    put();
    expect(loadProgress(dir, [ID], at(1800))[ID].state).toBe('active');
    expect(loadProgress(dir, [ID], at(1801))[ID])
      .toMatchObject({ state: 'idle', updated: UPDATED, event: 'tool-start' });
  });

  it('запись стареет прямо в кеше, без нового чтения, а кеш не портится', () => {
    put();
    const read = vi.spyOn(fs, 'readFileSync');
    expect(loadProgress(dir, [ID], at(1800))[ID].state).toBe('active');
    expect(loadProgress(dir, [ID], at(1801))[ID].state).toBe('idle');
    expect(loadProgress(dir, [ID], at(1799))[ID].state).toBe('active');
    expect(read).toHaveBeenCalledTimes(1);
  });

  it('новая запись хука возвращает active', () => {
    put();
    expect(loadProgress(dir, [ID], at(4000))[ID].state).toBe('idle');
    put({ updated: UPDATED + 4000 });
    expect(loadProgress(dir, [ID], at(4005))[ID].state).toBe('active');
  });

  it('кнопки ответов видят запись как есть: по залипшей active печатать нельзя', () => {
    put();
    const reader = createProgressReader();
    vi.spyOn(Date, 'now').mockReturnValue(at(86_400));
    expect(reader.read(dir, ID).state).toBe('active');
    expect(reader.read(dir, ID, { fresh: true }).state).toBe('active');
  });
});

describe('createProgressReader', () => {
  const OTHER = 'e8afde49-0000-4c64-970e-46c05bf5d516';
  const THIRD = 'e8afde49-1111-4c64-970e-46c05bf5d516';

  function put(id, rec, mtimeSec = 2000) {
    const file = path.join(dir, `${id}.state.json`);
    fs.writeFileSync(file, JSON.stringify(rec));
    fs.utimesSync(file, mtimeSec, mtimeSec);
  }

  /** Обычное чтение по пути отдаёт `stale`, чтение через r+ — настоящий файл. */
  function staleByPath(stale) {
    const real = fs.readFileSync;
    return vi.spyOn(fs, 'readFileSync').mockImplementation((target, ...rest) => (
      typeof target === 'string' ? JSON.stringify(stale) : real(target, ...rest)));
  }

  it('чтение одной сессии не вытесняет кеш loadProgress', () => {
    // Запрос с одним id через общий кеш выбросил бы из него остальные сессии,
    // и кнопки панели задач чаще читали бы V:.
    for (const id of [ID, OTHER, THIRD]) put(id, { state: 'idle', updated: 2000 });
    loadProgress(dir, [ID, OTHER], 1000);
    expect(createProgressReader().read(dir, THIRD)?.state).toBe('idle');

    const read = vi.spyOn(fs, 'readFileSync');
    expect(Object.keys(loadProgress(dir, [ID, OTHER], 1500))).toEqual([ID, OTHER]);
    expect(read).not.toHaveBeenCalled();
  });

  it('держит запись 3 с и перечитывает по сроку и по mtime', () => {
    const clock = vi.spyOn(Date, 'now');
    const reader = createProgressReader();
    put(ID, { state: 'active', updated: 2000 });
    clock.mockReturnValue(1000);
    expect(reader.read(dir, ID).state).toBe('active');
    put(ID, { state: 'review', updated: 2000 });
    clock.mockReturnValue(3999);
    expect(reader.read(dir, ID).state).toBe('active');
    clock.mockReturnValue(4000);
    expect(reader.read(dir, ID).state).toBe('review');
    put(ID, { state: 'idle', updated: 2001 }, 2001);
    expect(reader.read(dir, ID).state).toBe('idle');
  });

  it('у другой сессии и другого каталога прежняя запись не всплывает', () => {
    const reader = createProgressReader();
    put(ID, { state: 'active', updated: 2000 });
    put(OTHER, { state: 'review', updated: 2000 });
    expect(reader.read(dir, ID).state).toBe('active');
    expect(reader.read(dir, OTHER).state).toBe('review');
    expect(reader.read(path.join(dir, 'нет'), OTHER)).toBe(null);
  });

  it('старое содержимое при свежем mtime перечитывается через r+', () => {
    put(ID, { state: 'idle', updated: 2000 });
    staleByPath({ state: 'active', updated: 1500 });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(createProgressReader().read(dir, ID)?.state).toBe('idle');
    expect(warn).toHaveBeenCalledOnce();
  });

  it('нет файла, каталога или id — null', () => {
    const reader = createProgressReader();
    expect(reader.read(dir, ID)).toBe(null);
    expect(reader.read('', ID)).toBe(null);
    expect(reader.read(dir, '')).toBe(null);
    expect(reader.read(dir, ID, { fresh: true })).toBe(null);
  });

  it('fresh читает через r+ мимо кеша, даже когда mtime и updated сходятся', () => {
    const reader = createProgressReader();
    put(ID, { state: 'review', updated: 2000 });
    staleByPath({ state: 'idle', updated: 2000 });
    expect(reader.read(dir, ID).state).toBe('idle');
    expect(reader.read(dir, ID, { fresh: true }).state).toBe('review');
    put(ID, { state: 'active', updated: 2000 });
    expect(reader.read(dir, ID, { fresh: true }).state).toBe('active');
  });

  it('после fresh обычное чтение отдаёт то же, а не прежнюю запись кеша', () => {
    // Отказ из-за нового ответа должен сразу показать новые вопросы.
    const reader = createProgressReader();
    put(ID, { state: 'review', updated: 2000 });
    expect(reader.read(dir, ID).state).toBe('review');
    put(ID, { state: 'active', updated: 2000 });
    expect(reader.read(dir, ID, { fresh: true }).state).toBe('active');
    expect(reader.read(dir, ID).state).toBe('active');
  });

  it('fresh: r+ не открылся или JSON битый — null, обычного чтения нет', () => {
    // Печатать по старым данным нельзя: лучше отказ.
    const reader = createProgressReader();
    put(ID, { state: 'review', updated: 2000 });
    expect(reader.read(dir, ID).state).toBe('review');
    const read = vi.spyOn(fs, 'readFileSync');
    const open = vi.spyOn(fs, 'openSync').mockImplementation(() => { throw new Error('EACCES'); });
    expect(reader.read(dir, ID, { fresh: true })).toBe(null);
    expect(open).toHaveBeenCalledWith(path.join(dir, `${ID}.state.json`), 'r+');
    expect(read).not.toHaveBeenCalled();
    open.mockRestore();
    fs.writeFileSync(path.join(dir, `${ID}.state.json`), '{"state":');
    expect(reader.read(dir, ID, { fresh: true })).toBe(null);
  });
});
