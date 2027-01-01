import { describe, it, expect, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createResumeAnswer, stateAbsent } from './resume-answer.js';
import { claudeCommands } from '../../commands/claude-commands.js';

const ID = '11111111-2222-3333-4444-555555555555';

describe('второй копии нет: Send из Answer и claude-session-open', () => {
  function setup({ resume = async () => ({ ok: true, action: 'resume' }), sleep } = {}) {
    const opening = new Map();
    const resumeClaudeSession = vi.fn(resume);
    const winMan = {
      getClaudeWtConfig: () => ({ progressDir: 'p' }),
      claudeWtDumpSession: () => ({ cwd: '/p', title: 'demo', vendor: '', live: false }),
      claudeWtSessions: () => ({ ok: true, sessions: [] }),
      resumeClaudeSession,
    };
    let time = 1_000_000;
    let humanAt = 0;
    const answer = createResumeAnswer({
      winMan, opening, now: () => time, readProgress: () => ({ humanAt }),
      sleep: sleep ?? (async (ms) => { time += ms; humanAt = 2; }),
    });
    const commands = claudeCommands({ winMan, opening, log: () => {}, notify: () => {}, slots: () => [], now: () => time });
    const open = (id = ID) => commands['claude-session-open']({ action: 'terminal', id });
    return { answer, open, resumeClaudeSession };
  }

  it.each([['по id', ID], ['по имени', 'demo']])('идёт подъём из Answer — session-open %s отвечает pending', async (_name, key) => {
    // Ожидание не кончается: запуск всё время теста идёт.
    const t = setup({ sleep: () => new Promise(() => {}) });
    void t.answer.send(ID, 'привет');
    await vi.waitFor(() => expect(t.resumeClaudeSession).toHaveBeenCalledTimes(1));
    expect(await t.open(key)).toEqual({ action: 'pending' });
    expect(t.resumeClaudeSession).toHaveBeenCalledTimes(1);
  });

  it('тёзка по заголовку не держит ответ другой сессии', async () => {
    const t = setup({ sleep: () => new Promise(() => {}) });
    void t.answer.send(ID, 'привет');
    await vi.waitFor(() => expect(t.resumeClaudeSession).toHaveBeenCalledTimes(1));
    void t.answer.send('22222222-2222-3333-4444-555555555555', 'привет');
    await vi.waitFor(() => expect(t.resumeClaudeSession).toHaveBeenCalledTimes(2));
  });

  it('идёт или только что прошло открытие через session-open — Send не запускает второй раз', async () => {
    let done;
    const t = setup({ resume: () => new Promise((r) => { done = r; }) });
    const opened = t.open();
    expect(await t.answer.send(ID, 'привет')).toEqual({ result: 'refused', reason: 'сессия запускается' });
    done({ ok: true, action: 'resume' });
    await opened;
    expect(await t.answer.send(ID, 'привет')).toEqual({ result: 'refused', reason: 'сессия запускается' });
    expect(t.resumeClaudeSession).toHaveBeenCalledTimes(1);
  });

  it('неудавшийся подъём защиту снимает: session-open открывает сразу', async () => {
    const resume = vi.fn().mockResolvedValueOnce({ ok: false, reason: 'ENOENT' }).mockResolvedValue({ ok: true, action: 'resume' });
    const t = setup({ resume });
    expect((await t.answer.send(ID, 'привет')).result).toBe('refused');
    expect(await t.open()).toEqual({ action: 'resume' });
  });
});

describe('подтверждение', () => {
  it('замеченное кадром подтверждение не теряется, когда чтения потом не удаются', async () => {
    let state = { humanAt: 1 };
    let time = 1_000_000;
    let answer;
    answer = createResumeAnswer({
      now: () => time,
      winMan: {
        getClaudeWtConfig: () => ({ progressDir: 'p' }),
        claudeWtDumpSession: () => ({ cwd: '/p', title: 't', vendor: '', live: false }),
        resumeClaudeSession: async () => ({ ok: true }),
      },
      readProgress: () => state,
      sleep: async (ms) => {
        time += ms;
        state = { humanAt: 5 };
        answer.status('c1', false);
        state = null;
      },
    });
    expect((await answer.send('c1', 'привет', { since: 1 })).result).toBe('sent');
  });
});

describe('ответ закрытой сессии без state.json', () => {
  it.each([['файла нет — подтверждение любой humanAt', true, 'sent'], ['файл есть, но не читается — refused', false, 'refused']])(
    '%s', async (_name, absent, result) => {
      let state = null;
      const resume = createResumeAnswer({
        winMan: {
          getClaudeWtConfig: () => ({ progressDir: 'p' }),
          claudeWtDumpSession: () => ({ cwd: '/p', title: 't', vendor: '', live: false }),
          resumeClaudeSession: async () => ({ ok: true }),
        },
        readProgress: () => state,
        absent: () => absent,
        sleep: async () => { state = { humanAt: 5 }; },
      });
      expect((await resume.send('c1', 'привет')).result).toBe(result);
    },
  );

  it('stateAbsent: ENOENT при живом каталоге — да; нет каталога или файл есть — нет', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'w11m-state-'));
    try {
      expect(stateAbsent(dir, 'x')).toBe(true);
      fs.writeFileSync(path.join(dir, 'x.state.json'), '{}');
      expect(stateAbsent(dir, 'x')).toBe(false);
      expect(stateAbsent(path.join(dir, 'нет'), 'x')).toBe(false);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('поддержка вендоров в resume-answer', () => {
  it.each(['codex', 'agy'])('target принимает закрытую %s и send запускает её в фоне с подтверждением по humanAt', async (vendor) => {
    const dump = { cwd: '/p/demo', title: `demo-${vendor}`, vendor, live: false };
    const resumeClaudeSession = vi.fn(async () => ({ ok: true, action: 'resume' }));
    let time = 1_000_000;
    let humanAt = 100;
    const resume = createResumeAnswer({
      now: () => time,
      winMan: {
        getClaudeWtConfig: () => ({ progressDir: 'p' }),
        claudeWtDumpSession: () => dump,
        resumeClaudeSession,
      },
      readProgress: () => ({ humanAt, updated: 90 }),
      sleep: async (ms) => {
        time += ms;
        humanAt = 200;
      },
    });
    expect(resume.target('v1')).toBe(dump);
    expect(await resume.send('v1', 'продолжи', { since: 100 })).toEqual({ result: 'sent', resumed: true });
    expect(resumeClaudeSession).toHaveBeenCalledWith(expect.objectContaining({
      id: 'v1', cwd: '/p/demo', name: `demo-${vendor}`, background: true,
    }));
  });

  it.each([
    ['unknown vendor', { vendor: 'zzz', cwd: '/p/demo', live: false }],
    ['локальный cwd', { vendor: 'agy', cwd: 'C:\\work\\demo', live: false }],
    ['локальный cwd codex', { vendor: 'codex', cwd: 'C:\\work\\demo', live: false }],
  ])('target отклоняет %s', (_name, dump) => {
    const resume = createResumeAnswer({
      winMan: {
        getClaudeWtConfig: () => ({ progressDir: 'p' }),
        claudeWtDumpSession: () => dump,
      },
    });
    expect(resume.target('v1')).toBeNull();
  });
});

describe('сессия lost: окно осталось, агента нет', () => {
  function setup({ row = { lost: true, live: true }, closed = { closed: true }, humanAt: start = 1 } = {}) {
    const order = [];
    const world = { row: { cwd: '/p', title: 'demo', vendor: '', ...row }, humanAt: start, time: 1_000_000 };
    const winMan = {
      getClaudeWtConfig: () => ({ progressDir: 'p' }),
      claudeWtDumpSession: () => world.row,
      closeDeadWindow: vi.fn(async () => { order.push('close'); return closed; }),
      resumeClaudeSession: vi.fn(async () => { order.push('resume'); return { ok: true }; }),
    };
    const answer = createResumeAnswer({
      winMan, now: () => world.time, readProgress: () => ({ humanAt: world.humanAt }),
      sleep: async (ms) => { world.time += ms; world.humanAt = 9; },
    });
    return { answer, winMan, order, world };
  }

  it('target берёт и lost, а живую без lost — нет', () => {
    expect(setup().answer.target(ID)).toBeTruthy();
    expect(setup({ row: { live: true } }).answer.target(ID)).toBeNull();
  });

  it.each(['codex', 'agy'])('%s — так же', (vendor) => {
    expect(setup({ row: { lost: true, live: true, vendor } }).answer.target(ID)).toBeTruthy();
  });

  it.each([['закрылось', { closed: true }], ['не закрылось', { closed: false, reason: 'live ssh inside' }]])(
    'Send: мёртвое окно сначала закрывается (%s), потом подъём', async (_name, closed) => {
      const t = setup({ closed });
      expect((await t.answer.send(ID, 'привет', { since: 1 })).result).toBe('sent');
      expect(t.winMan.closeDeadWindow).toHaveBeenCalledWith({ id: ID, title: 'demo' });
      expect(t.order).toEqual(['close', 'resume']);
      expect(t.winMan.resumeClaudeSession.mock.calls[0][0]).not.toHaveProperty('bounds');
    },
  );

  it('codex при live: false — окно тоже закрывается до подъёма', async () => {
    const t = setup({ row: { lost: true, live: false, vendor: 'codex' } });
    expect((await t.answer.send(ID, 'привет', { since: 1 })).result).toBe('sent');
    expect(t.order).toEqual(['close', 'resume']);
  });

  it('отказ до запуска окно не трогает', async () => {
    const t = setup({ humanAt: 5 });
    expect((await t.answer.send(ID, 'привет', { since: 1 })).result).toBe('stale');
    expect(t.winMan.closeDeadWindow).not.toHaveBeenCalled();
  });

  it('закрытую без lost не закрываем', async () => {
    const t = setup({ row: { live: false } });
    await t.answer.send(ID, 'привет', { since: 1 });
    expect(t.winMan.closeDeadWindow).not.toHaveBeenCalled();
  });

  it('пока дамп держит lost, подтверждённый запуск не отпускается: второй Send не поднимает копию', async () => {
    const t = setup();
    await t.answer.send(ID, 'привет', { since: 1 });
    expect(t.answer.status(ID, true)).toBe('ответ отправлен');
    expect(await t.answer.send(ID, 'ещё', { since: 9 })).toEqual({ result: 'refused', reason: 'сессия запускается' });
    t.world.row = { ...t.world.row, lost: undefined };
    expect(t.answer.status(ID, true)).toBeNull();
    expect(t.winMan.resumeClaudeSession).toHaveBeenCalledTimes(1);
  });
});
