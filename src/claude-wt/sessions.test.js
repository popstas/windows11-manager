import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startNetReads, netReads } from './net-reads.js';
import { resolveBellMailTitles } from './bell-mail-helpers.js';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

// Мокается модуль целиком, а не через vi.spyOn: sessions.js держит ссылку на
// импортированную функцию с момента импорта, и подмена свойства её не достанет.
//
// Для пустого каталога (``, что и шлют все тесты без явного progressDir) мок
// ведёт себя как настоящий progressStamp('') — стабильный 0, иначе старые
// тесты на кэш по mtime ловили бы лишний re-read просто от смены отметки на
// каждый вызов. Для непустого каталога отметка растёт с каждым вызовом — так
// в тестах ниже видно, действительно ли переход usesHookStamps в false
// перестаёт её спрашивать, а не просто совпадает по случайно одинаковому
// возврату.
const progressStamp = vi.hoisted(() => {
  let n = 0;
  return vi.fn(dir => (dir ? ++n : 0));
});
vi.mock('./progress.js', async (importOriginal) => ({
  ...await importOriginal(),
  progressStamp,
}));

import {
  loadSessionIndex, loadShellSessions, invalidateSessionIndex, loadDumpSessionFor,
  localDumpPath, sessionDumps, loadSessionIndexFor, loadBackgroundAgentsFor, loadShellSessionsFor,
  loadProjectOwnersFor, loadSessionIndexAndOwnersFor, loadSessionSourcesFor, loadVendorsFor, loadLiveTitlesFor,
  loadCodexChildIdsFor, loadOrphanChildIdsFor,
} from './sessions.js';

// loadSessionIndex keeps its cache at module scope, keyed by path. Every test
// therefore writes to its own file inside the temp dir, so nothing leaks from
// one case into the next.
let dir;
let n = 0;

const dumpWith = (...titles) => ({
  sessions: titles.map((title, i) => ({ id: `s${i}`, title, cwd: `/p${i}`, live: true, mtime: 100 + i })),
});

// То же самое, но с activityAt на каждой сессии — дамп, для которого
// usesHookStamps становится false и progressStamp выпадает из ключа кэша.
const withStamps = (...titles) => ({
  sessions: titles.map((title, i) => ({
    id: `s${i}`, title, cwd: `/p${i}`, live: true, mtime: 100 + i, activityAt: 1000 + i,
  })),
});

// Explicit mtimes: two writes in a row can land on the same timestamp, and
// "re-read only when the mtime changed" is exactly what is under test here.
const T0 = new Date(1700000000000);
const T1 = new Date(1700000005000);

describe('strict bell mail candidates', () => {
  const first = 'a0000000-0000-4000-8000-000000000001';
  const second = 'a0000000-0000-4000-8000-000000000002';
  const entry = (id, activityAt, fields = {}) => ({
    id, title: 'agent', vendor: 'codex', live: true, activityAt, ...fields,
  });
  const window = { id: 17, title: '✳ agent', pid: 42 };

  function sources(remote, local) {
    const sessionsFile = freshPath();
    writeDump(sessionsFile, { sessions: remote }, T0);
    if (local) writeDump(localDumpPath(dir), { sessions: local }, T0);
    return { sessionsFile, features: { localSource: Boolean(local) } };
  }

  it.each(['missing', 'broken', 'stale', 'future'])('blocks local mute with %s required remote until verified', kind => {
    const cfg = sources([], [entry(second, 10)]);
    const read = at => loadSessionIndexAndOwnersFor(cfg, at, dir, true);
    if (kind === 'missing') fs.unlinkSync(cfg.sessionsFile);
    if (kind === 'broken') fs.writeFileSync(cfg.sessionsFile, '{');
    if (kind === 'stale') writeDump(cfg.sessionsFile, { sessions: [] }, new Date(+T0 - 301_000));
    if (kind === 'future') writeDump(cfg.sessionsFile, { sessions: [] }, T1);
    const initial = read(+T0);
    expect(initial.index.agent.id).toBe(second);
    expect(resolveBellMailTitles([window], initial.bellMailCandidates).size).toBe(0);
    writeDump(cfg.sessionsFile, { sessions: [entry(first, 20)] }, new Date(+T1 + 1));
    expect(resolveBellMailTitles([window], read(+T1 + 1).bellMailCandidates).size).toBe(0);
    writeDump(cfg.sessionsFile, { sessions: [] }, new Date(+T1 + 2));
    expect(resolveBellMailTitles([window], read(+T1 + 2).bellMailCandidates).size).toBe(1);
  });

  it('allows absent optional local but requires a verified read once present', () => {
    const cfg = sources([entry(first, 20)]);
    cfg.features.localSource = true;
    const count = at => resolveBellMailTitles([window],
      loadSessionIndexAndOwnersFor(cfg, at, dir, true).bellMailCandidates).size;
    expect(count(+T0)).toBe(1);
    fs.writeFileSync(localDumpPath(dir), '{}');
    expect(count(+T0 + 1)).toBe(0);
    writeDump(localDumpPath(dir), { sessions: [] }, T1);
    expect(count(+T1)).toBe(1);
  });

  it('remembers a local claimant after net cache eviction and disappearance', () => {
    let now = +T0;
    const network = startNetReads({ log: vi.fn(), keepMs: 1000, now: () => now, setIntervalFn: () => null });
    try {
      const cfg = sources([entry(first, 20)], [entry(second, 10)]);
      const count = () => resolveBellMailTitles([window],
        loadSessionIndexAndOwnersFor(cfg, now, dir, true).bellMailCandidates).size;
      expect(count()).toBe(0);
      fs.unlinkSync(localDumpPath(dir));
      now += 1001;
      netReads().pass();
      expect(count()).toBe(0);
      writeDump(localDumpPath(dir), { sessions: [] }, new Date(now));
      now += 1001;
      netReads().pass();
      expect(count()).toBe(1);
    } finally {
      network.stop();
    }
  });

  it('keeps live namesakes with different ranks before selecting the picker winner', () => {
    const cfg = sources([entry(first, 20), entry(second, 10)]);
    const { index, bellMailCandidates } = loadSessionIndexAndOwnersFor(cfg, +T0, dir, true);
    expect(index.agent).toMatchObject({ id: first, ambiguous: false });
    expect(resolveBellMailTitles([window], bellMailCandidates).size).toBe(0);
  });

  it('ignores only a namesake whose process is confirmed closed', () => {
    const count = sessions => resolveBellMailTitles([window],
      loadSessionIndexAndOwnersFor(sources(sessions), +T0, dir, true).bellMailCandidates).size;
    expect(count([entry(first, 20), entry(second, 10, { live: false })])).toBe(1);
    for (const live of [true, undefined, null, 'false', 0]) {
      expect(count([entry(first, 20), entry(second, 10, { live })])).toBe(0);
    }
    expect(count([entry(first, 20, { live: false })])).toBe(0);
  });

  it('keeps local and remote namesakes before the remote winner overwrites local', () => {
    const cfg = sources([entry(first, 20)], [entry(second, 10)]);
    const { index, bellMailCandidates } = loadSessionIndexAndOwnersFor(cfg, +T0, dir, true);
    expect(index.agent.id).toBe(first);
    expect(resolveBellMailTitles([window], bellMailCandidates).size).toBe(0);
  });

  it.each(['{', '{}', '{"sessions":42}'])('keeps a previous title claimant as a blocker for %s', (invalid) => {
    const cfg = sources([entry(first, 20)], [entry(second, 10)]);
    const readCandidates = at => loadSessionIndexAndOwnersFor(cfg, at, dir, true).bellMailCandidates;
    expect(resolveBellMailTitles([window], readCandidates(+T0)).size).toBe(0);
    const local = localDumpPath(dir);
    fs.writeFileSync(local, invalid);
    fs.utimesSync(local, T1, T1);
    expect(resolveBellMailTitles([window], readCandidates(+T1)).size).toBe(0);
    writeDump(local, { sessions: [] }, new Date(+T1 + 1000));
    expect(resolveBellMailTitles([window], readCandidates(+T1 + 1000)).size).toBe(1);
  });

  it('keeps the ordinary fallback read but disallows a positive match when the cache bypass fails', () => {
    const cfg = sources([entry(first, 20)]);
    fs.chmodSync(cfg.sessionsFile, 0o400);
    try {
      const { index, bellMailCandidates } = loadSessionIndexAndOwnersFor(cfg, +T0, dir, true);
      expect(index.agent.id).toBe(first);
      expect(resolveBellMailTitles([window], bellMailCandidates).size).toBe(0);
    } finally {
      fs.chmodSync(cfg.sessionsFile, 0o600);
    }
    const { bellMailCandidates } = loadSessionIndexAndOwnersFor(cfg, +T0 + 16_000, dir, true);
    expect(resolveBellMailTitles([window], bellMailCandidates).size).toBe(1);
  });

  it('counts a second candidate that the ordinary title normalization also matches', () => {
    const cfg = sources([entry(first, 20), entry(second, 10, { title: '$ agent', vendor: undefined })]);
    const { index, bellMailCandidates } = loadSessionIndexAndOwnersFor(cfg, +T0, dir, true);
    expect(index.agent.id).toBe(first);
    expect(resolveBellMailTitles([window], bellMailCandidates).size).toBe(0);
  });

  it('deduplicates a UUID across sources without hiding an unknown or ambiguous sibling window', () => {
    const cfg = sources([entry(first, 20)], [entry(first.toUpperCase(), 10)]);
    const { bellMailCandidates } = loadSessionIndexAndOwnersFor(cfg, +T0, dir, true);
    expect(resolveBellMailTitles([window], bellMailCandidates))
      .toEqual(new Map([[first, { pid: 42, titleKey: 'agent' }]]));
    expect(resolveBellMailTitles([window, { ...window, id: 18, pid: 0 }], bellMailCandidates).size).toBe(0);
    expect(resolveBellMailTitles([{ ...window, title: 'unknown' }], bellMailCandidates).size).toBe(0);
  });

  it('refuses to prove a mapping from an old dump or a vanished source', () => {
    const cfg = sources([entry(first, 20)]);
    const readCandidates = at => loadSessionIndexAndOwnersFor(cfg, at, dir, true).bellMailCandidates;
    expect(resolveBellMailTitles([window], readCandidates(+T0 + 301_000)).size).toBe(0);
    expect(resolveBellMailTitles([window], readCandidates(+T0)).size).toBe(1);
    fs.unlinkSync(cfg.sessionsFile);
    expect(resolveBellMailTitles([window], readCandidates(+T0 + 1)).size).toBe(0);
  });
});

function writeDump(filePath, dump, when) {
  fs.writeFileSync(filePath, JSON.stringify(dump));
  fs.utimesSync(filePath, when, when);
}

function freshPath() {
  return path.join(dir, `dump-${n++}.json`);
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-wt-sessions-'));
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('loadSessionIndex', () => {
  it('indexes a valid dump by title', () => {
    const p = freshPath();
    writeDump(p, dumpWith('ccfzf'), T0);
    expect(loadSessionIndex(p)).toEqual({
      ccfzf: { id: 's0', cwd: '/p0', title: 'ccfzf', live: true, ambiguous: false },
    });
  });

  it('does not re-read the file while its mtime is unchanged', () => {
    const p = freshPath();
    writeDump(p, dumpWith('ccfzf'), T0);
    const first = loadSessionIndex(p);
    // Содержимое подменено, mtime возвращён прежний: если бы файл читался
    // каждый раз, здесь появился бы 'home' — демон опрашивает раз в секунду,
    // а дамп меняется пару раз в день, ради этого кэш и существует.
    writeDump(p, dumpWith('home'), T0);
    expect(loadSessionIndex(p)).toEqual(first);
    expect(loadSessionIndex(p).home).toBeUndefined();
  });

  it('re-reads the file after its mtime changes', () => {
    const p = freshPath();
    writeDump(p, dumpWith('ccfzf'), T0);
    loadSessionIndex(p);
    writeDump(p, dumpWith('home'), T1);
    const index = loadSessionIndex(p);
    expect(index.home).toEqual({ id: 's0', cwd: '/p0', title: 'home', live: true, ambiguous: false });
    expect(index.ccfzf).toBeUndefined();
  });

  it('re-reads the file once the cached index is older than its max age', () => {
    const p = freshPath();
    writeDump(p, dumpWith('ccfzf'), T0);
    const base = 1_000_000;
    loadSessionIndex(p, '', base);
    // Тот же mtime, другое содержимое — ровно то, что видит долгоживущий
    // процесс на сетевом диске: клиент SMB отдаёт ему закэшированные атрибуты,
    // и кэш, который верит одному mtime, привязывает окна к сессиям, которых в
    // дампе давно нет.
    writeDump(p, dumpWith('home'), T0);
    expect(loadSessionIndex(p, '', base + 1000).home).toBeUndefined();
    expect(loadSessionIndex(p, '', base + 20000).home)
      .toEqual({ id: 's0', cwd: '/p0', title: 'home', live: true, ambiguous: false });
  });

  it('invalidateSessionIndex forces a re-read even within the age window', () => {
    const p = freshPath();
    writeDump(p, dumpWith('ccfzf'), T0);
    const base = 1_000_000;
    loadSessionIndex(p, '', base);
    writeDump(p, dumpWith('home'), T0);
    invalidateSessionIndex();
    expect(loadSessionIndex(p, '', base + 1000).home)
      .toEqual({ id: 's0', cwd: '/p0', title: 'home', live: true, ambiguous: false });
  });

  it('yields an empty index for a path that does not exist', () => {
    expect(loadSessionIndex(path.join(dir, 'never-written.json'))).toEqual({});
  });

  it('yields an empty index for an unparseable dump', () => {
    const p = freshPath();
    fs.writeFileSync(p, '{ half a write');
    expect(loadSessionIndex(p)).toEqual({});
  });

  it('yields an empty index for an empty path', () => {
    expect(loadSessionIndex('')).toEqual({});
  });

  it('keeps serving the last good index when the path becomes unreachable', () => {
    const p = freshPath();
    writeDump(p, dumpWith('ccfzf'), T0);
    const good = loadSessionIndex(p);
    // V: отвалился. Потерять все сессии из-за моргнувшего сетевого диска хуже,
    // чем отдать слегка устаревший индекс.
    fs.rmSync(p);
    expect(loadSessionIndex(p)).toEqual(good);
    expect(loadSessionIndex(p).ccfzf.id).toBe('s0');
  });

  it('does not serve another path\'s cached index when a path is unreachable', () => {
    const cached = freshPath();
    writeDump(cached, dumpWith('ccfzf'), T0);
    loadSessionIndex(cached);
    expect(loadSessionIndex(path.join(dir, 'other.json'))).toEqual({});
  });

  it('re-reads within the age window when a title is wanted', () => {
    // Маковская развилка, портированная сюда: у окна, которого нет в индексе,
    // ждать пятнадцать секунд незачем — сессию за ним завели секунды назад.
    // Вхолостую спрос не возникает вовсе: окна не меняются часами.
    const p = freshPath();
    writeDump(p, dumpWith('ccfzf'), T0);
    const base = 1_000_000;
    loadSessionIndex(p, '', base);

    // Тот же mtime намеренно: ровно этот случай кэш и держит — на сетевом
    // диске statSync минутами отдаёт долгоживущему процессу прежнюю отметку.
    writeDump(p, dumpWith('home'), T0);

    expect(loadSessionIndex(p, '', base + 1000).home)
      .toBeUndefined();
    expect(loadSessionIndex(p, '', base + 1000, true).home)
      .toEqual({ id: 's0', cwd: '/p0', title: 'home', live: true, ambiguous: false });
  });
});

describe('warning throttle', () => {
  // Свежая копия модуля: lastWarnedAt живёт в области модуля, и предупреждения
  // из тестов выше уже израсходовали бы первое окно.
  async function freshModule() {
    vi.resetModules();
    return (await import('./sessions.js')).loadSessionIndex;
  }

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('warns once per five minutes, not once per tick', async () => {
    const load = await freshModule();
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const missing = path.join(dir, 'never-mounted.json');
    // Демон тикает раз в секунду по сетевому пути: отвалившийся V: без троттла
    // превращается в поток одинаковых строк в логе.
    load(missing);
    load(missing);
    load(missing);
    expect(errors).toHaveBeenCalledTimes(1);
  });

  it('warns again after the interval has passed', async () => {
    const load = await freshModule();
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const missing = path.join(dir, 'never-mounted.json');
    const base = Date.now();
    load(missing);
    vi.spyOn(Date, 'now').mockReturnValue(base + 6 * 60 * 1000);
    load(missing);
    expect(errors).toHaveBeenCalledTimes(2);
  });
});

describe('loadSessionIndex against a lying read cache', () => {
  // Кэш SMB отдаёт содержимое поколением назад, и отличить это чтение от
  // честного нельзя — поэтому дамп читается только после сброса кэша. Локально
  // сбрасывать нечего; здесь проверяется, что сам сброс ничего не ломает.
  it('reads the dump after asking the OS to drop what it cached', () => {
    const p = freshPath();
    writeDump(p, dumpWith('ccfzf'), T0);
    const open = vi.spyOn(fs, 'openSync');
    try {
      expect(loadSessionIndex(p).ccfzf.id).toBe('s0');
      expect(open).toHaveBeenCalledWith(p, 'r+');
    } finally {
      open.mockRestore();
    }
  });

  it('leaves the file it opened untouched', () => {
    // Открытие на запись — единственный способ сломать read lease, но писать в
    // дамп мы не имеем права: его владелец на той стороне.
    const p = freshPath();
    writeDump(p, dumpWith('ccfzf'), T0);
    const before = fs.readFileSync(p, 'utf8');
    loadSessionIndex(p);
    expect(fs.readFileSync(p, 'utf8')).toBe(before);
  });

  it('still reads a dump it cannot open for writing', () => {
    const p = freshPath();
    writeDump(p, dumpWith('ccfzf'), T0);
    fs.chmodSync(p, 0o444);
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      expect(loadSessionIndex(p).ccfzf.id).toBe('s0');
    } finally {
      errors.mockRestore();
      fs.chmodSync(p, 0o644);
    }
  });
});

describe('loadSessionIndex и отметка каталога состояний', () => {
  it('перестаёт статить каталог состояний, когда дамп несёт activityAt', () => {
    // progressStamp — сетевой stat на V: в каждом тике демона, то есть раз в
    // секунду. Он там только ради зависимости, которой больше нет.
    const p = freshPath();
    writeDump(p, withStamps('ccfzf'), T0);
    loadSessionIndex(p, '/progress');            // первое чтение: ещё не знаем
    progressStamp.mockClear();
    writeDump(p, withStamps('ccfzf'), T1);
    loadSessionIndex(p, '/progress');
    expect(progressStamp).not.toHaveBeenCalled();
  });

  it('продолжает статить каталог, когда дамп поля не несёт', () => {
    const p = freshPath();
    writeDump(p, dumpWith('ccfzf'), T0);
    loadSessionIndex(p, '/progress');
    progressStamp.mockClear();
    writeDump(p, dumpWith('ccfzf'), T1);
    loadSessionIndex(p, '/progress');
    expect(progressStamp).toHaveBeenCalled();
  });

  // Опасная половина: одних только счётчиков вызовов недостаточно, потому что
  // они ничего не говорят о самом индексе. Ниже — те же три сценария
  // инвалидации, что и в 'loadSessionIndex' выше (смена mtime, MAX_AGE_MS,
  // invalidateSessionIndex), но на дампе с activityAt на каждой сессии —
  // именно там, где progressStamp выпадает из ключа кэша, и где регресс в
  // индексации был бы не пойман старыми тестами (у dumpWith() поля нет).
  it('re-reads the file after its mtime changes, even once progressStamp stops being consulted', () => {
    const p = freshPath();
    writeDump(p, withStamps('ccfzf'), T0);
    loadSessionIndex(p, '/progress');             // учится: usesHookStamps === false
    progressStamp.mockClear();
    writeDump(p, withStamps('home'), T1);
    const index = loadSessionIndex(p, '/progress');
    expect(progressStamp).not.toHaveBeenCalled();
    expect(index.home).toEqual({ id: 's0', cwd: '/p0', title: 'home', live: true, ambiguous: false });
    expect(index.ccfzf).toBeUndefined();
  });

  it('re-reads once the cached index is older than max age, even with activityAt on every session', () => {
    const p = freshPath();
    writeDump(p, withStamps('ccfzf'), T0);
    const base = 1_000_000;
    loadSessionIndex(p, '/progress', base);       // учится: usesHookStamps === false
    // Ровно на этом, первом после установления режима чтении кэшевый stamp
    // ещё хранит настоящее, ненулевое значение progressStamp с того момента,
    // когда режим ещё не был известен, — а вычисленный stamp уже 0, раз
    // usesHookStamps теперь false. Несовпадение бьёт по условию кэша и
    // безопасно, но один раз пересобирает дамп заново, даже без смены mtime.
    // Даём этому осесть до начала отсчёта MAX_AGE_MS, иначе тест ловил бы
    // этот безвредный лишний пересбор, а не то, что проверяет.
    loadSessionIndex(p, '/progress', base);
    progressStamp.mockClear();
    // Тот же mtime, другое содержимое — врущий SMB-кэш; без stamp в ключе
    // единственная страховка здесь — срок годности MAX_AGE_MS.
    writeDump(p, withStamps('home'), T0);
    expect(loadSessionIndex(p, '/progress', base + 1000).home).toBeUndefined();
    expect(loadSessionIndex(p, '/progress', base + 20000).home)
      .toEqual({ id: 's0', cwd: '/p0', title: 'home', live: true, ambiguous: false });
    expect(progressStamp).not.toHaveBeenCalled();
  });

  it('invalidateSessionIndex forces a re-read even with activityAt on every session', () => {
    const p = freshPath();
    writeDump(p, withStamps('ccfzf'), T0);
    const base = 1_000_000;
    loadSessionIndex(p, '/progress', base);       // учится: usesHookStamps === false
    progressStamp.mockClear();
    writeDump(p, withStamps('home'), T0);
    invalidateSessionIndex();
    // Сброс кэша забывает и usesHookStamps: следующее чтение снова «не знает»
    // и опять спрашивает сеть — ровно как первое чтение нового пути.
    expect(loadSessionIndex(p, '/progress', base + 1000).home)
      .toEqual({ id: 's0', cwd: '/p0', title: 'home', live: true, ambiguous: false });
    expect(progressStamp).toHaveBeenCalled();
  });
});

describe('loadShellSessions', () => {
  it('сессии с фоновой командой из того же дампа', () => {
    const p = freshPath();
    writeDump(p, { sessions: [
      { id: 'a', title: 'x', cwd: '/x', live: true, mtime: 1, shell: true },
      { id: 'b', title: 'y', cwd: '/y', live: true, mtime: 2, shell: false },
    ] }, T0);
    expect([...loadShellSessions(p, '', 1)]).toEqual(['a']);
  });

  it('нет файла — пусто, а не падение', () => {
    expect(loadShellSessions(path.join(dir, 'нет.json'), '', 1).size).toBe(0);
    expect(loadShellSessions('', '', 1).size).toBe(0);
  });
});

describe('features.localSource: два дампа', () => {
  // Местный дамп лежит в «доме» — подставляем временный каталог.
  const setup = ({ remote, local, localSource = true }) => {
    const remotePath = freshPath();
    if (remote) writeDump(remotePath, remote, T0);
    if (local) writeDump(localDumpPath(dir), local, T0);
    return { cfg: { sessionsFile: remotePath, progressDir: '', features: { localSource } } };
  };
  const dump = list => ({ sessions: list });

  it('sessionDumps: без выключателя — только удалённый; с ним — и местный, без progressDir', () => {
    expect(sessionDumps({ sessionsFile: 'V:/d.json', progressDir: 'V:/p' }, dir))
      .toEqual([{ path: 'V:/d.json', progressDir: 'V:/p', local: false }]);
    expect(sessionDumps({ sessionsFile: 'V:/d.json', progressDir: 'V:/p', features: { localSource: true } }, dir))
      .toEqual([
        { path: 'V:/d.json', progressDir: 'V:/p', local: false },
        { path: path.join(dir, '.ccfzf.sessions.json'), progressDir: '', local: true },
      ]);
  });

  it('индекс — из обоих дампов; тёзку выигрывает удалённая сессия', () => {
    const { cfg } = setup({
      remote: dump([{ id: 'r1', title: 'ccfzf', cwd: '/r' }, { id: 'r2', title: 'twin', cwd: '/r' }]),
      local: dump([{ id: 'l1', title: 'Режим ускорения', cwd: 'C:\\p' }, { id: 'l2', title: 'twin', cwd: 'C:\\p' }]),
    });
    const idx = loadSessionIndexFor(cfg, Date.now(), false, dir);
    expect(idx.ccfzf.id).toBe('r1');
    expect(idx['Режим ускорения'].id).toBe('l1');
    expect(idx.twin.id).toBe('r2');
  });

  it('выключатель снят — местный дамп не читается', () => {
    const { cfg } = setup({ remote: dump([{ id: 'r1', title: 'ccfzf' }]), local: dump([{ id: 'l1', title: 'local' }]), localSource: false });
    expect(Object.keys(loadSessionIndexFor(cfg, Date.now(), false, dir))).toEqual(['ccfzf']);
  });

  it('местного дампа нет — удалённый индекс как раньше, без жалобы в журнал', () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { cfg } = setup({ remote: dump([{ id: 'r1', title: 'ccfzf' }]) });
    expect(Object.keys(loadSessionIndexFor(cfg, Date.now(), false, dir))).toEqual(['ccfzf']);
    expect(err).not.toHaveBeenCalled();
    err.mockRestore();
  });

  it('два дампа кэшируются каждый своим путём и не вытесняют друг друга', () => {
    const { cfg } = setup({ remote: dump([{ id: 'r1', title: 'ccfzf' }]), local: dump([{ id: 'l1', title: 'local' }]) });
    const read = vi.spyOn(fs, 'readFileSync');
    loadSessionIndexFor(cfg, 1000, false, dir);
    const first = read.mock.calls.length;
    loadSessionIndexFor(cfg, 2000, false, dir);
    expect(read.mock.calls.length).toBe(first);
    read.mockRestore();
  });

  it('фоновые агенты и сессии с фоновой командой — из обоих', () => {
    const { cfg } = setup({
      remote: dump([{ id: 'r1', title: 'p', live: true, shell: true }, { id: 'rb', kind: 'background', parent: 'r1', title: 'p' }]),
      local: dump([{ id: 'l1', title: 'q', live: true, shell: true }, { id: 'lb', kind: 'background', parent: 'l1', title: 'q' }]),
    });
    expect(Object.keys(loadBackgroundAgentsFor(cfg, Date.now(), dir)).sort()).toEqual(['l1', 'r1']);
    expect([...loadShellSessionsFor(cfg, Date.now(), dir)].sort()).toEqual(['l1', 'r1']);
  });

  it('владельцы сессий (projectCwd) — из обоих, удалённый перебивает на том же id', () => {
    const { cfg } = setup({
      remote: dump([
        { id: 'r1', title: 'p', cwd: '/p/a.wt', projectCwd: '/p/a' },
        { id: 'x', title: 'x', cwd: '/p/x.wt', projectCwd: '/p/x-remote' },
      ]),
      local: dump([
        { id: 'l1', title: 'q', cwd: 'C:/q/sub', projectCwd: 'C:/q' },
        { id: 'x', title: 'x', cwd: '/p/x.wt', projectCwd: '/p/x-local' },
      ]),
    });
    expect(loadProjectOwnersFor(cfg, Date.now(), dir)).toEqual({ r1: '/p/a', l1: 'C:/q', x: '/p/x-remote' });
  });
});

describe('loadSessionIndexAndOwnersFor', () => {
  it('индекс и владельцы — одним stat дампа', () => {
    const p = freshPath();
    writeDump(p, { sessions: [{ id: 'w', title: 'wt', cwd: '/p/a.feat', projectCwd: '/p/a', live: true, mtime: 1 }] }, T0);
    const stat = vi.spyOn(fs, 'statSync');
    const got = loadSessionIndexAndOwnersFor({ sessionsFile: p, progressDir: '' }, 1, dir);
    expect(stat.mock.calls.filter(([f]) => f === p)).toHaveLength(1);
    stat.mockRestore();
    expect(got.index.wt).toMatchObject({ id: 'w', cwd: '/p/a.feat' });
    expect(got.owners).toEqual({ w: '/p/a' });
  });
});

describe('loadLiveTitlesFor', () => {
  it('заголовки живых сессий, и тех, что в индексе перекрыла мёртвая тёзка', () => {
    const file = freshPath();
    writeDump(file, { sessions: [
      { id: 'a', title: 'alive', cwd: '/p', mtime: 1, live: true },
      { id: 'b', title: 'dead', cwd: '/p', mtime: 2, live: false },
      { id: 'c', title: 'twin', cwd: '/p', mtime: 3, live: false },
    ] }, T0);
    writeDump(localDumpPath(dir), { sessions: [{ id: 'd', title: 'twin', cwd: '/p', mtime: 1, live: true }] }, T0);
    const cfg = { sessionsFile: file, progressDir: '', features: { localSource: true } };
    expect(loadLiveTitlesFor(cfg, 1, dir)).toEqual(new Set(['alive', 'twin']));
  });
});

describe('loadSessionSourcesFor', () => {
  it('индекс, фоновые агенты, фоновые команды и дерево из обоих дампов — по одному stat на дамп', () => {
    const p = freshPath();
    const local = localDumpPath(dir);
    const dump = (id, title) => ({ sessions: [
      { id, title, live: true, shell: true, headId: `h-${id}`, cwd: `/p/${id}.wt`, projectCwd: `/p/${id}`,
        leaf: id === 'r1', cacheAt: id === 'r1' ? 100 : 200, deploy: [{ target: `nb:${id}`, branch: 'b', pr: 1, since: 's' }] },
      { id: `${id}-bg`, kind: 'background', parent: id, title },
    ] });
    writeDump(p, dump('r1', 'remote'), T0);
    writeDump(local, dump('l1', 'local'), T0);
    const cfg = { sessionsFile: p, progressDir: '', features: { localSource: true } };
    const stat = vi.spyOn(fs, 'statSync');
    const got = loadSessionSourcesFor(cfg, 1, dir);
    expect(stat.mock.calls.map(([f]) => f)).toEqual([p, local]);
    stat.mockRestore();
    // То же, что у отдельных загрузчиков.
    expect(got).toEqual({
      index: loadSessionIndexFor(cfg, 1, false, dir),
      agents: loadBackgroundAgentsFor(cfg, 1, dir),
      shells: loadShellSessionsFor(cfg, 1, dir),
      deploys: {
        r1: [{ target: 'nb:r1', branch: 'b', pr: 1, since: 's' }],
        l1: [{ target: 'nb:l1', branch: 'b', pr: 1, since: 's' }],
      },
      heads: { r1: 'h-r1', l1: 'h-l1' },
      cacheAts: { r1: 100, l1: 200 },
      // false тоже хранится: удалённый источник перебивает местный булевым.
      leaves: { r1: true, l1: false },
      live: { r1: true, 'r1-bg': true, l1: true, 'l1-bg': true },
      owners: loadProjectOwnersFor(cfg, 1, dir),
      vendors: loadVendorsFor(cfg, 1, dir),
      contexts: {},
    });
    expect(got.owners).toEqual({ r1: '/p/r1', l1: '/p/l1' });
    // Строки Claude вендора не несут.
    expect(got.vendors).toEqual({});
    expect([...got.shells].sort()).toEqual(['l1', 'r1']);
  });

  it('битый дамп — меток кеша нет', () => {
    expect(loadSessionSourcesFor({ sessionsFile: freshPath(), progressDir: '' }, 1, dir).cacheAts).toEqual({});
  });

  it('дампа нет или в нём битый JSON — дерево пустое', () => {
    const broken = freshPath();
    fs.writeFileSync(broken, '{not json');
    expect(loadSessionSourcesFor({ sessionsFile: broken, progressDir: '' }, 1, dir).heads).toEqual({});
    expect(loadSessionSourcesFor({ sessionsFile: freshPath(), progressDir: '' }, 1, dir).heads).toEqual({});
  });
});

describe('loadProjectOwnersFor', () => {
  it('битый дамп и недоступный путь — пусто, а не падение', () => {
    const broken = freshPath();
    fs.writeFileSync(broken, '{not json');
    expect(loadProjectOwnersFor({ sessionsFile: broken, progressDir: '' }, 1, dir)).toEqual({});
    expect(loadProjectOwnersFor({ sessionsFile: path.join(dir, 'нет.json'), progressDir: '' }, 1, dir)).toEqual({});
    expect(loadProjectOwnersFor({}, 1, dir)).toEqual({});
  });
});

describe('codex-строки дампа', () => {
  const codexDump = () => ({ sessions: [
    { id: 'c1', title: 'claude-a', cwd: '/p/a', live: true, mtime: 100, activityAt: 100, kind: 'interactive' },
    {
      id: 'x1', title: 'bus-smoke-codex', cwd: '/p/a', live: true, mtime: 200.5, activityAt: 210,
      kind: 'interactive', vendor: 'codex',
      agent: { state: 'active', summary: 'Читаю план', turnAt: 205, contextPct: 12 },
    },
  ] });

  it('окно bus-smoke-codex находит строку codex в индексе — тем же путём, что Claude', () => {
    const p = freshPath();
    writeDump(p, codexDump(), T0);
    const cfg = { sessionsFile: p, progressDir: '' };
    const index = loadSessionIndexFor(cfg, 1, false, dir);
    expect(index['bus-smoke-codex']).toMatchObject({ id: 'x1', cwd: '/p/a', title: 'bus-smoke-codex' });
    expect(index['claude-a']).toEqual({ id: 'c1', cwd: '/p/a', title: 'claude-a', live: true, ambiguous: false });
  });

  it('вендоры из того же прохода: только codex, agent с updated из activityAt', () => {
    const p = freshPath();
    writeDump(p, codexDump(), T0);
    const cfg = { sessionsFile: p, progressDir: '' };
    const stat = vi.spyOn(fs, 'statSync');
    const got = loadSessionSourcesFor(cfg, 1, dir);
    expect(stat.mock.calls.filter(([f]) => f === p)).toHaveLength(1);
    stat.mockRestore();
    expect(got.vendors).toEqual({
      x1: { vendor: 'codex', agent: { state: 'active', summary: 'Читаю план', turnAt: 205, contextPct: 12, updated: 210 } },
    });
    expect(loadVendorsFor(cfg, 1, dir)).toEqual(got.vendors);
    expect(loadSessionIndexAndOwnersFor(cfg, 1, dir).vendors).toEqual(got.vendors);
  });
});

describe('loadCodexChildIdsFor', () => {
  it('codex-строки с headId из обоих дампов; Claude-дети не добавляются', () => {
    const p = freshPath();
    const local = localDumpPath(dir);
    writeDump(p, { sessions: [
      { id: 'c-kid', title: 'kid', cwd: '/p', live: true, headId: 'h' },
      { id: 'x-kid', title: 'bus-smoke-codex', cwd: '/p', live: true, vendor: 'codex', headId: 'h' },
      { id: 'x-free', title: 'free-codex', cwd: '/p', live: true, vendor: 'codex' },
    ] }, T0);
    writeDump(local, { sessions: [
      { id: 'x-local', title: 'local-codex', cwd: '/q', live: true, vendor: 'codex', headId: 'h2' },
    ] }, T0);
    const cfg = { sessionsFile: p, progressDir: '', features: { localSource: true } };
    expect(loadCodexChildIdsFor(cfg, 1, dir)).toEqual(new Set(['x-kid', 'x-local']));
  });
});

describe('loadOrphanChildIdsFor', () => {
  const row = (id, extra = {}) => ({ id, title: id, cwd: '/p', ...extra });
  const orphans = (sessions, local) => {
    const p = freshPath();
    writeDump(p, { sessions }, T0);
    if (local) writeDump(localDumpPath(dir), { sessions: local }, T0);
    return loadOrphanChildIdsFor({ sessionsFile: p, progressDir: '', features: { localSource: Boolean(local) } }, 1, dir);
  };

  it('родитель не жив или его строки нет — ребёнок осиротел', () => {
    expect(orphans([
      row('dead', { live: false }), row('a', { live: true, headId: 'dead' }),
      row('x', { live: true, vendor: 'codex', headId: 'gone' }),
    ])).toEqual(new Set(['a', 'x']));
  });

  it('родитель жив — нет; ребёнок без headId — нет', () => {
    expect(orphans([
      row('h', { live: true }), row('a', { live: true, headId: 'h' }), row('free', { live: true }),
    ])).toEqual(new Set());
  });

  it('смотрит только прямого родителя', () => {
    expect(orphans([
      row('g', { live: false }), row('h', { live: true, headId: 'g' }), row('a', { live: true, headId: 'h' }),
    ])).toEqual(new Set(['h']));
  });

  it('данных нет (дамп без live, пустой, не прочитан) — прежнее поведение', () => {
    expect(orphans([row('h'), row('a', { headId: 'h' }), row('b', { headId: 'gone' })])).toEqual(new Set());
    expect(orphans([])).toEqual(new Set());
    expect(loadOrphanChildIdsFor({ sessionsFile: path.join(dir, 'no-such.json'), progressDir: '' }, 1, dir)).toEqual(new Set());
  });

  it('строка родителя без live в дампе, где live есть у других, — не осиротил', () => {
    expect(orphans([row('h'), row('a', { live: true, headId: 'h' })])).toEqual(new Set());
  });

  it('родитель из местного дампа тоже считается', () => {
    expect(orphans(
      [row('a', { live: true, headId: 'r' }), row('r', { live: true })],
      [row('l', { live: true }), row('b', { live: true, headId: 'l' })],
    )).toEqual(new Set());
  });
});

describe('loadDumpSessionFor', () => {
  // Без `r+` кеш клиента SMB может отдать старое содержимое: для запуска это «не знаем».
  it.skipIf(process.getuid?.() === 0)('перед запуском дамп, не открывшийся мимо кеша, не в счёт', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'w11m-rows-'));
    try {
      const sessionsFile = path.join(dir, 's.json');
      fs.writeFileSync(sessionsFile, JSON.stringify({ sessions: [{ id: 'a', live: false }] }), { mode: 0o444 });
      expect(loadDumpSessionFor({ sessionsFile }, 'a')).toMatchObject({ live: false });
      expect(loadDumpSessionFor({ sessionsFile }, 'a', { fresh: true })).toBeNull();
    } finally {
      invalidateSessionIndex();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('дамп перестал читаться — `live: false` из кеша не в счёт', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'w11m-rows-'));
    try {
      const sessionsFile = path.join(dir, 's.json');
      fs.writeFileSync(sessionsFile, JSON.stringify({ sessions: [{ id: 'a', cwd: '/p', title: 't', live: false }] }));
      expect(loadDumpSessionFor({ sessionsFile }, 'a', { nowMs: 1000 })).toEqual({ cwd: '/p', title: 't', vendor: '', live: false });
      fs.rmSync(sessionsFile);
      expect(loadDumpSessionFor({ sessionsFile }, 'a', { nowMs: 2000 })).toBeNull();
    } finally {
      invalidateSessionIndex();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
