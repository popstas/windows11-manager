import fs from 'fs';
import os from 'os';
import path from 'path';
import { describe, it, expect, vi } from 'vitest';
import { createChildIds, childrenMutedNow, CHILD_IDS_REFRESH_MS } from './child-ids.js';
import { BELL_FLAG_OFF, BELL_FLAG_CHILDREN_OFF } from './bell-children-helpers.js';

const MIN = 60_000;

function setup({ dirIds = [], registry = [], codexIds, orphanIds } = {}) {
  const t = { now: 1_000_000 };
  const state = { dirIds, registry, codexIds: codexIds ?? [], orphanIds: orphanIds ?? [] };
  const winMan = {
    getClaudeWtConfig: () => ({ sessionsFile: 'V:/.ccfzf.sessions.json' }),
    ...(codexIds ? { claudeWtCodexChildIds: vi.fn(() => new Set(state.codexIds)) } : {}),
    ...(orphanIds ? { claudeWtOrphanChildIds: vi.fn(() => new Set(state.orphanIds)) } : {}),
  };
  const readDir = vi.fn(() => state.dirIds.map(id => `${id}.json`));
  const log = vi.fn();
  const childIds = createChildIds({
    winMan, log, readDir, readRegistry: () => state.registry, now: () => t.now,
  });
  return { t, state, readDir, log, childIds, winMan };
}

describe('createChildIds', () => {
  it('берёт детей из каталога children рядом с файлом сессий', () => {
    const { readDir, childIds } = setup({ dirIds: ['kid'] });
    expect(childIds()).toEqual(new Set(['kid']));
    expect(readDir).toHaveBeenCalledWith('V:/.ccfzf/children');
  });

  it('сетевой каталог читается раз в 15 с, а не на каждую сборку слотов', () => {
    const { t, state, readDir, childIds } = setup({ dirIds: ['kid'] });
    childIds();
    state.dirIds = ['kid', 'new'];
    t.now += CHILD_IDS_REFRESH_MS - 1;
    expect(childIds()).toEqual(new Set(['kid']));
    expect(readDir).toHaveBeenCalledTimes(1);

    t.now += 1;
    expect(childIds()).toEqual(new Set(['kid', 'new']));
    expect(readDir).toHaveBeenCalledTimes(2);
    expect(CHILD_IDS_REFRESH_MS).toBe(15_000);
  });

  it('только что открытый ребёнок виден сразу — из местного реестра', () => {
    const { t, state, childIds } = setup();
    expect(childIds()).toEqual(new Set());
    state.registry = [{ sessionId: 'fresh', headId: 'head', windowId: 1, at: t.now }];
    expect(childIds()).toEqual(new Set(['fresh']));
  });

  it('старой записи местного реестра не верит: ребёнка могли отпустить', () => {
    const { t, state, childIds } = setup();
    state.registry = [{ sessionId: 'old', headId: 'head', windowId: 1, at: t.now }];
    t.now += 10 * MIN + 1;
    expect(childIds()).toEqual(new Set());
  });

  it('сбой чтения не роняет сборку слотов: остаётся последний список, в логе одна строка', () => {
    const { t, readDir, log, childIds } = setup({ dirIds: ['kid'] });
    childIds();
    readDir.mockImplementation(() => { throw new Error('V: отвалился'); });
    for (let i = 0; i < 3; i += 1) {
      t.now += CHILD_IDS_REFRESH_MS;
      expect(childIds()).toEqual(new Set(['kid']));
    }
    expect(log).toHaveBeenCalledTimes(1);
    expect(log.mock.calls[0][0]).toContain('V: отвалился');

    // Неудача тоже ждёт свой срок: повтор на каждую сборку держал бы службу.
    expect(readDir).toHaveBeenCalledTimes(4);
    childIds();
    expect(readDir).toHaveBeenCalledTimes(4);
  });

  it('сбой местного реестра не мешает каталогу и пишется в лог один раз', () => {
    const { t, state, log, childIds } = setup({ dirIds: ['kid'] });
    // Так ведёт себя readChildren без конфига.
    Object.defineProperty(state, 'registry', { get() { throw new Error('Конфиг не найден'); } });
    for (let i = 0; i < 3; i += 1) {
      expect(childIds()).toEqual(new Set(['kid']));
      t.now += CHILD_IDS_REFRESH_MS;
    }
    expect(log).toHaveBeenCalledTimes(1);
  });

  it('отпущенный ребёнок (head adopt --release) перестаёт быть ребёнком', () => {
    const { t, state, childIds } = setup({ dirIds: ['kid'] });
    expect(childIds()).toEqual(new Set(['kid']));
    state.dirIds = [];
    t.now += CHILD_IDS_REFRESH_MS;
    expect(childIds()).toEqual(new Set());
  });

  // Каталог настоящий: подменённое чтение бросает и там, где живое молчит.
  it('пропавший каталог (так выглядит и отвалившийся V:) не стирает список', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'child-ids-'));
    try {
      const dir = path.join(root, '.ccfzf', 'children');
      fs.mkdirSync(dir, { recursive: true });
      for (const name of ['kid.json', '.tmp.json', 'note.txt']) fs.writeFileSync(path.join(dir, name), '{}');
      const t = { now: 1_000_000 };
      const log = vi.fn();
      const childIds = createChildIds({
        winMan: { getClaudeWtConfig: () => ({ sessionsFile: path.join(root, '.ccfzf.sessions.json') }) },
        log, readRegistry: () => [], now: () => t.now,
      });
      expect(childIds()).toEqual(new Set(['kid']));

      fs.renameSync(dir, `${dir}-gone`);
      t.now += CHILD_IDS_REFRESH_MS;
      expect(childIds()).toEqual(new Set(['kid']));
      expect(log).toHaveBeenCalledTimes(1);

      fs.renameSync(`${dir}-gone`, dir);
      fs.unlinkSync(path.join(dir, 'kid.json'));
      t.now += CHILD_IDS_REFRESH_MS;
      expect(childIds()).toEqual(new Set());
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('createChildIds: codex-дети из дампа', () => {
  it('codex-ребёнок (agentId из дампа) добавляется к каталогу, набор детей Claude прежний', () => {
    const claude = setup({ dirIds: ['kid', 'spawn-of-codex'] }).childIds();
    const { childIds } = setup({ dirIds: ['kid', 'spawn-of-codex'], codexIds: ['agent-x'] });
    const got = childIds();
    expect(got).toEqual(new Set(['kid', 'spawn-of-codex', 'agent-x']));
    // Всё, что было в наборе Claude, на месте; добавлен только codex.
    expect([...got].filter(id => !claude.has(id))).toEqual(['agent-x']);
  });

  it('дамп читается с той же частотой, что каталог', () => {
    const { t, state, childIds, winMan } = setup({ codexIds: ['a'] });
    childIds();
    state.codexIds = ['a', 'b'];
    t.now += CHILD_IDS_REFRESH_MS - 1;
    expect(childIds()).toEqual(new Set(['a']));
    t.now += 1;
    expect(childIds()).toEqual(new Set(['a', 'b']));
    expect(winMan.claudeWtCodexChildIds).toHaveBeenCalledTimes(2);
  });

  it('сбой чтения дампа: остаётся прежний список codex, каталог работает, в логе одна строка', () => {
    const { t, childIds, winMan, log } = setup({ dirIds: ['kid'], codexIds: ['a'] });
    childIds();
    winMan.claudeWtCodexChildIds.mockImplementation(() => { throw new Error('dump gone'); });
    t.now += CHILD_IDS_REFRESH_MS;
    expect(childIds()).toEqual(new Set(['kid', 'a']));
    t.now += CHILD_IDS_REFRESH_MS;
    childIds();
    expect(log.mock.calls.filter(([m]) => m.includes('dump gone'))).toHaveLength(1);
  });
});

describe('createChildIds: осиротевшие дети (родитель не жив)', () => {
  it('из каталога и из codex вычитаются, дети живого родителя остаются', () => {
    const { childIds } = setup({ dirIds: ['kid', 'orphan'], codexIds: ['x-kid', 'x-orphan'], orphanIds: ['orphan', 'x-orphan'] });
    expect(childIds()).toEqual(new Set(['kid', 'x-kid']));
  });

  it('свежая запись местного реестра остаётся ребёнком: дамп её ещё не догнал', () => {
    const { t, state, childIds } = setup({ dirIds: ['fresh'], orphanIds: ['fresh'] });
    state.registry = [{ sessionId: 'fresh', headId: 'head', windowId: 1, at: t.now }];
    expect(childIds()).toEqual(new Set(['fresh']));
  });

  it('сбой чтения дампа: остаётся прежний список осиротевших', () => {
    const { t, childIds, winMan } = setup({ dirIds: ['kid', 'orphan'], orphanIds: ['orphan'] });
    childIds();
    winMan.claudeWtOrphanChildIds.mockImplementation(() => { throw new Error('dump gone'); });
    t.now += CHILD_IDS_REFRESH_MS;
    expect(childIds()).toEqual(new Set(['kid']));
  });
});

describe('childrenMutedNow', () => {
  const home = () => fs.mkdtempSync(path.join(os.tmpdir(), 'bell-mode-'));

  it('флагов нет — режим all, дети не тихие', () => {
    const dir = home();
    expect(childrenMutedNow(dir)).toBe(false);
    fs.rmSync(dir, { recursive: true });
  });

  it('off или no children — тихие', () => {
    for (const flag of [BELL_FLAG_OFF, BELL_FLAG_CHILDREN_OFF]) {
      const dir = home();
      fs.writeFileSync(path.join(dir, flag), '');
      expect(childrenMutedNow(dir)).toBe(true);
      fs.rmSync(dir, { recursive: true });
    }
  });
});
