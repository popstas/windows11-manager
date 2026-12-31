import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, expect, vi, beforeAll, afterAll, afterEach } from 'vitest';

// claudeWtSessions с настоящими sessions.js, progress.js и meta.js: проверяется,
// сколько раз она ходит за файлами. На машине они лежат на сетевом диске, и
// каждое обращение держит службу. Окна, мониторы и слоты — заглушки.
const cfg = vi.hoisted(() => ({ enabled: true, statePath: 's' }));
const extra = vi.hoisted(() => ({ windows: [], background: new Set(), marks: {} }));
vi.mock('../windows.js', () => ({
  getWindows: () => [
    ...['asking', 'building', 'forked'].map((title, i) => ({ id: i + 1, getTitle: () => `✳ ${title}` })),
    ...extra.windows,
  ],
}));
vi.mock('./taskbar-hide-store.js', () => ({ backgroundIds: () => extra.background, backgroundWindows: () => [] }));
vi.mock('../monitors.js', () => ({ getMons: () => [] }));
vi.mock('./index.js', () => ({ getClaudeWtConfig: () => cfg, isTerminalWindow: () => true }));
vi.mock('./state.js', () => ({ readState: () => ({ slots: { ask: {}, build: {}, fork: {} }, marks: extra.marks }) }));

const { claudeWtSessions, claudeWtWindowSessions } = await import('./view.js');
const { waitingSessions } = await import('./dock/waiting.js');

const CHOICES = { id: 'c1', questions: [{ n: 1, options: ['a', 'b'] }], marks: ['придуманнаястрокаответа'] };

let dir;
let dumpPath;
let turnAt;

beforeAll(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-wt-view-'));
  dumpPath = path.join(dir, 'dump.json');
  cfg.sessionsFile = dumpPath;
  cfg.progressDir = dir;
  const updated = Math.floor(Date.now() / 1000);
  turnAt = updated;
  const session = (id, title, over = {}) => ({ id, title, cwd: `/x/${id}`, live: true, mtime: 1, activityAt: updated, ...over });
  fs.writeFileSync(dumpPath, JSON.stringify({
    sessions: [
      session('ask', 'asking', { agent: { contextTokens: 90000 }, deploy: [{ target: 'nb:windows11-manager', branch: 'feat/x', pr: 104, since: 's' }] }),
      session('build', 'building', { shell: true, headId: 'mid' }),
      // Ни слота, ни окна: для дерева хватает записи в дампе.
      session('mid', 'middle', { headId: 'ask' }),
      session('fork', 'forked', { agent: { contextPct: 8, contextTokens: 84520, compactPct: 21, compactAt: updated } }),
      session('bg', 'forked', { kind: 'background', parent: 'fork' }),
      session('born', 'newborn'),
      session('hush', 'hushed'),
      session('gone', 'closed-head', { live: false }),
    ],
  }));
  const record = (id, over) => fs.writeFileSync(
    path.join(dir, `${id}.state.json`), JSON.stringify({ state: 'review', event: 'stop', updated, ...over }),
  );
  record('ask', { choices: CHOICES });
  record('build', { state: 'active', event: 'tool-done' });
  record('fork', { updated: updated - 10, contextPct: 25, contextTokens: 245270, compactPct: 61 });
  record('bg', { choices: CHOICES });
  record('born', {});
  record('hush', { quiet: true, loudAt: updated - 100 });
});

afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));
afterEach(() => vi.restoreAllMocks());

describe('claudeWtSessions — признаки для меток доски', () => {
  it('отдаёт полное дерево heads, включая сессию без слота на этой машине', () => {
    // Ряд группы на доске обходит потомков по этому дереву: `mid` без слота в
    // списке сессий нет, и обход по `headId` строк оборвался бы на нём.
    const res = claudeWtSessions({ openOnly: true });
    expect(res.heads).toEqual({ build: 'mid', mid: 'ask' });
    expect(res.sessions.map((s) => s.id)).not.toContain('mid');
  });

  it('closed — только явно `live: false`: отложенная закрытая не гасит потомков', () => {
    expect([...claudeWtSessions({ openOnly: true }).closed]).toEqual(['gone']);
  });

  it('вопросы — из записи самой сессии, фоновая команда — из дампа', () => {
    const rows = claudeWtSessions({ openOnly: true }).sessions;
    expect(rows.map((s) => [s.id, s.agentSessionId, s.agentAsks, s.agentShell])).toEqual([
      ['ask', 'ask', true, false],
      ['build', 'build', false, true],
      // Вопросы задал фоновый агент, а кнопки ответов читают запись самой сессии.
      ['fork', 'bg', false, false],
    ]);
  });

  it('захват выкатки — из дампа, у остальных пусто', () => {
    const rows = claudeWtSessions({ openOnly: true }).sessions;
    expect(Object.fromEntries(rows.map((s) => [s.id, s.agentDeploy]))).toEqual({
      ask: [{ target: 'nb:windows11-manager', branch: 'feat/x', pr: 104, since: 's' }],
      build: [],
      fork: [],
    });
  });

  it('работа внука доходит до head через сессию без слота', () => {
    const rows = claudeWtSessions({ openOnly: true }).sessions;
    expect(rows.filter((s) => s.agentChildrenActive).map((s) => s.id)).toEqual(['ask']);
  });

  it('обращений к файлам не больше прежнего: дамп проверяется один раз за вызов', () => {
    claudeWtSessions({ openOnly: true });
    // Второй вызов: отметка каталога из первого чтения дампа уходит из ключа кеша.
    claudeWtSessions({ openOnly: true });
    const stat = vi.spyOn(fs, 'statSync');
    const read = vi.spyOn(fs, 'readFileSync');
    const open = vi.spyOn(fs, 'openSync');
    claudeWtSessions({ openOnly: true });
    const files = stat.mock.calls.map(([file]) => path.basename(String(file)));

    // До меток дамп проверялся дважды: ради индекса и ради фоновых агентов.
    expect(files.filter((f) => f === 'dump.json')).toHaveLength(1);
    expect(files.filter((f) => f.endsWith('.state.json')).sort())
      .toEqual(['ask.state.json', 'bg.state.json', 'build.state.json', 'fork.state.json']);
    expect(read).not.toHaveBeenCalled();
    expect(open).not.toHaveBeenCalled();
  });
});

describe('claudeWtSessions — контекст и метка сжатия из дампа', () => {
  it('значения дампа перекрывают state.json, compactAt доходит до строки', () => {
    // У `fork` работает фоновый `bg`, свои поля строка берёт у него: снимаем
    // его запись на время проверки.
    const file = path.join(dir, 'bg.state.json');
    const saved = fs.readFileSync(file);
    fs.rmSync(file);
    try {
      const row = claudeWtSessions({ openOnly: true, oneOff: true }).sessions.find((s) => s.id === 'fork');
      expect(row).toMatchObject({ agentContextPct: 8, agentContextTokens: 84520, agentCompactPct: 21 });
      expect(row.agentCompactAt).toBeGreaterThan(0);
    } finally {
      fs.writeFileSync(file, saved);
    }
  });
});

describe('claudeWtSessions — частичный agent строки файла дампа', () => {
  it('перекрывает только свои ключи; состояние и остальное — из state.json', () => {
    const row = claudeWtSessions({ openOnly: true, oneOff: true }).sessions.find((s) => s.id === 'ask');
    expect(row).toMatchObject({
      agentState: 'review', agentEvent: 'stop', agentContextTokens: 90000,
      agentContextPct: 0, agentCompactPct: 0, agentCompactAt: 0,
    });
    expect(row).not.toHaveProperty('vendor');
  });
});

describe('claudeWtSessions — окно, свёрнутое с рождения', () => {
  const born = () => claudeWtSessions({ openOnly: true }).sessions.find((s) => s.id === 'born');
  afterEach(() => { extra.windows = []; extra.background = new Set(); });
  const minimized = () => [{ id: 9, getTitle: () => 'newborn', getBounds: () => ({ x: -32000, y: -32000 }) }];

  it('есть в списке без слота; без окна — нет', () => {
    expect(born()).toBeUndefined();
    extra.windows = minimized();
    expect(born()).toMatchObject({ open: true, windowId: 9, cwd: '/x/born', title: 'newborn', bounds: null, minimized: true });
  });

  it('с отметкой background свёрнутой не называется', () => {
    extra.windows = minimized();
    extra.background = new Set(['born']);
    expect(born()).toMatchObject({ open: true, minimized: false });
  });
});

describe('claudeWtSessions — отметки скрытой сессии без слота', () => {
  const minimized = (id, title) => ({ id, getTitle: () => title, getBounds: () => ({ x: -32000, y: -32000 }) });
  const waiting = () => waitingSessions(claudeWtSessions({ openOnly: true, oneOff: true }).sessions).map((w) => w.id);
  afterEach(() => { extra.windows = []; extra.marks = {}; });

  it('seen убирает из ждущих, новая запись агента возвращает, unread возвращает', () => {
    extra.windows = [minimized(9, 'newborn')];
    expect(waiting()).toContain('born');
    extra.marks = { born: { focusedAt: turnAt, unreadAt: 0 } };
    expect(waiting()).not.toContain('born');
    // Отметка старее записи хука — ход после неё.
    extra.marks = { born: { focusedAt: turnAt - 1, unreadAt: 0 } };
    expect(waiting()).toContain('born');
    extra.marks = { born: { focusedAt: turnAt - 1, unreadAt: turnAt + 5 } };
    expect(waiting()).toContain('born');
  });

  it('тихий ход после seen не возвращает', () => {
    extra.windows = [minimized(10, 'hushed')];
    extra.marks = { hush: { focusedAt: turnAt - 50, unreadAt: 0 } };
    expect(waiting()).not.toContain('hush');
  });

  it('службам окон отметка видна; хоткею проекта (brief) — нет', () => {
    extra.windows = [minimized(9, 'newborn')];
    extra.marks = { born: { focusedAt: 100, unreadAt: 200 } };
    expect(claudeWtWindowSessions([{ id: 9, title: 'newborn' }])[0]).toMatchObject({ focusedAt: 100, unreadAt: 200 });
    expect(claudeWtSessions({ brief: true }).sessions.find((s) => s.id === 'born').focusedAt).toBe(0);
  });
});
