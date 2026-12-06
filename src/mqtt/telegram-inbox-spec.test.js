import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { startInboxes, defaultFs } from './telegram-inbox.js';

const MIN = 60 * 1000;

let root;
let dir;
let statePath;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'inbox-spec-'));
  dir = path.join(root, 'incoming');
  fs.mkdirSync(path.join(dir, 'processed'), { recursive: true });
  statePath = path.join(root, 'state', 'claude-wt.json');
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

const stateFile = name => path.join(root, 'state', `${name}-inbox.json`);
const put = name => fs.writeFileSync(path.join(dir, name), 'hello');

/** Элемент inboxes: по умолчанию со скиллом; `live` — ответ isInboxSessionLive (null — функции нет). */
function setup({ inbox = {}, clock = { t: 0 }, live = false, openOk = true, io = defaultFs, claudeExtra = {} } = {}) {
  const logged = [];
  const opened = [];
  const winMan = {
    getClaudeWtConfig: () => ({
      statePath,
      launchInboxSpec: { args: ['ssh', '{specB64}'] },
      ...claudeExtra,
      inboxes: [{
        name: 'tg', enabled: true, dir, cwd: '/vault', fileDir: 'files/incoming', skill: 'telegram-message-analyze',
        settleMs: 0, gapMs: 0, ...inbox,
      }],
    }),
    openInboxSession: vi.fn(async (req) => {
      opened.push(req);
      return openOk ? { ok: true, action: 'spawn', sessionName: req.name, focused: true } : { ok: false, reason: 'boom' };
    }),
  };
  if (live !== null) winMan.isInboxSessionLive = vi.fn(() => live);
  const watcher = startInboxes({
    winMan,
    log: (msg, level) => logged.push(level ? `${level}: ${msg}` : msg),
    deps: { io, autostart: false, now: () => clock.t, sleep: async () => {}, schedule: () => 0, cancel: () => {} },
  });
  const pass = async (advanceMs = 1000) => {
    watcher.tick();
    clock.t += advanceMs;
    await watcher.idle();
  };
  // Открыть файл: первый проход запоминает размер, второй — открывает.
  const openFirst = async () => { await pass(); await pass(); await pass(); };
  return { watcher, winMan, opened, logged, pass, openFirst, clock };
}

describe('skill inbox: spec fields reach openInboxSession', () => {
  it('skill, once, dirs, log, inbox and the canonical name', async () => {
    const { opened, openFirst } = setup({ inbox: { once: true, processedDir: 'done', duplicatesDir: 'dups', log: '/var/log/i.log', sessionName: 'yesterday-{base}' } });
    put('2026-12-05.md');
    await openFirst();
    expect(opened).toEqual([{
      file: 'files/incoming/2026-12-05.md',
      name: 'yesterday-2026-12-05',
      cwd: '/vault',
      script: '',
      terminal: '',
      background: true,
      inbox: 'tg',
      skill: 'telegram-message-analyze',
      canonicalName: 'yesterday-2026-12-05',
      once: true,
      processedDir: 'done',
      duplicatesDir: 'dups',
      log: '/var/log/i.log',
    }]);
  });

  it('skillByUser picks the skill by sender; the others get the default', async () => {
    const { opened, openFirst } = setup({
      inbox: { skillByUser: { planfix_bot: 'planfix-inbox-analyze' }, sessionName: '{user}-tg-{date}' },
    });
    put('2026-12-06_10-00-00_planfix_bot_555.md');
    put('2026-12-06_10-00-01_olga_556.md');
    await openFirst();
    await openFirst();
    const bySkill = Object.fromEntries(opened.map(r => [r.file.split('/').pop(), r.skill]));
    expect(bySkill).toEqual({
      '2026-12-06_10-00-00_planfix_bot_555.md': 'planfix-inbox-analyze',
      '2026-12-06_10-00-01_olga_556.md': 'telegram-message-analyze',
    });
  });

  it('a repeated name gets -2 in name, while canonicalName stays without the suffix', async () => {
    const { opened, openFirst } = setup({ inbox: { sessionName: 'yesterday-fixed' } });
    put('a.md');
    put('b.md');
    await openFirst();
    await openFirst();
    expect(opened.map(r => [r.name, r.canonicalName])).toEqual([
      ['yesterday-fixed', 'yesterday-fixed'],
      ['yesterday-fixed-2', 'yesterday-fixed'],
    ]);
  });

  it('a script inbox request has no spec fields at all (old call shape)', async () => {
    const { opened, openFirst } = setup({ inbox: { skill: '', script: '.scripts/x' } });
    put('a.md');
    await openFirst();
    expect(Object.keys(opened[0]).sort()).toEqual(['background', 'cwd', 'file', 'name', 'script', 'terminal']);
  });

  it('script + skill: the inbox does not start, the log says why, no window', async () => {
    const { opened, logged, openFirst } = setup({ inbox: { script: '.scripts/x' } });
    put('a.md');
    await openFirst();
    expect(opened).toEqual([]);
    expect(logged).toContain('warn: [inbox:tg] not started: claudeWt.inboxes[tg]: set either script or skill, not both');
  });
});

describe('retry of a lost window (once, after 10 minutes)', () => {
  it('file still in the root after 10 minutes, no live session: one more launch with the same name', async () => {
    const { opened, logged, pass, openFirst, clock } = setup();
    put('a.md');
    await openFirst();
    expect(opened).toHaveLength(1);
    await pass(5 * MIN);
    expect(opened).toHaveLength(1);
    await pass(6 * MIN);
    await pass(1000);
    expect(opened).toHaveLength(2);
    expect(opened[1].name).toBe(opened[0].name);
    expect(opened[1].skill).toBe('telegram-message-analyze');
    // Повтор несёт retry: true, первый запуск — без поля.
    expect(opened[1].retry).toBe(true);
    expect('retry' in opened[0]).toBe(false);
    expect(logged.some(l => l.startsWith('warn: [inbox:tg] a.md: still in the inbox, opened 11 min ago, retrying once'))).toBe(true);
    expect(logged).toContain(`[inbox:tg] retry a.md as ${opened[0].name} (files/incoming/a.md)`);

    // Дальше — никаких повторов.
    for (let i = 0; i < 5; i += 1) await pass(30 * MIN);
    expect(opened).toHaveLength(2);
    expect(clock.t).toBeGreaterThan(2 * 60 * MIN);
  });

  it('a live session with that name: no retry, and not tried again later', async () => {
    const { winMan, opened, logged, pass, openFirst } = setup({ live: true });
    put('a.md');
    await openFirst();
    await pass(11 * MIN);
    await pass(1000);
    await pass(30 * MIN);
    expect(opened).toHaveLength(1);
    expect(winMan.isInboxSessionLive).toHaveBeenCalledTimes(1);
    expect(winMan.isInboxSessionLive).toHaveBeenCalledWith(opened[0].name);
    // «Сессия жива» на диск не пишется: файл состояния как у прошлой версии.
    expect(JSON.parse(fs.readFileSync(stateFile('tg'), 'utf8')).retried).toBeUndefined();
    expect(logged).toContain(`[inbox:tg] a.md: still in the inbox, but session ${opened[0].name} is alive, no retry`);
  });

  it('the file was carried to processed/: nothing to retry', async () => {
    const { winMan, opened, pass, openFirst } = setup();
    put('a.md');
    await openFirst();
    fs.renameSync(path.join(dir, 'a.md'), path.join(dir, 'processed', 'a.md'));
    await pass(11 * MIN);
    await pass(1000);
    expect(opened).toHaveLength(1);
    expect(winMan.isInboxSessionLive).not.toHaveBeenCalled();
  });

  it('works for a script inbox too (the 08.11 case), keeping the script call shape', async () => {
    const { opened, pass, openFirst } = setup({ inbox: { skill: '', script: '.scripts/telegram-incoming' } });
    put('a.md');
    await openFirst();
    await pass(11 * MIN);
    await pass(1000);
    expect(opened).toHaveLength(2);
    expect(Object.keys(opened[1]).sort()).toEqual(['background', 'cwd', 'file', 'name', 'script', 'terminal']);
  });

  it('a failed retry is the last one', async () => {
    const { winMan, opened, logged, pass, openFirst } = setup();
    put('a.md');
    await openFirst();
    winMan.openInboxSession.mockResolvedValue({ ok: false, reason: 'boom' });
    await pass(11 * MIN);
    await pass(1000);
    await pass(60 * MIN);
    expect(winMan.openInboxSession).toHaveBeenCalledTimes(2);
    expect(opened).toHaveLength(1);
    expect(logged).toContain('error: [inbox:tg] failed to open a.md: boom (retry was the last one)');
  });

  it('survives a service restart: the mark is in the state file and is not retried twice', async () => {
    const clock = { t: 0 };
    const first = setup({ clock });
    put('a.md');
    await first.openFirst();
    await first.pass(11 * MIN);
    await first.pass(1000);
    expect(first.opened).toHaveLength(2);
    const saved = JSON.parse(fs.readFileSync(stateFile('tg'), 'utf8'));
    expect(Object.keys(saved.retried)).toEqual(['a.md']);
    expect(Object.keys(saved.processed)).toEqual(['a.md']);
    first.watcher.stop();

    const second = setup({ clock });
    await second.pass(MIN);
    await second.pass(MIN);
    await second.pass(MIN);
    expect(second.opened).toEqual([]);
  });

  it('a restart after the first open, before 10 minutes: the new watcher still retries once', async () => {
    const clock = { t: 0 };
    const first = setup({ clock });
    put('a.md');
    await first.openFirst();
    first.watcher.stop();
    const second = setup({ clock });
    await second.pass(11 * MIN);
    await second.pass(1000);
    expect(second.opened.map(r => r.name)).toEqual([first.opened[0].name]);
  });

  it('a file opened more than a day ago (the stuck 08.11 one) is not retried', async () => {
    const clock = { t: 0 };
    put('old.md');
    fs.mkdirSync(path.dirname(stateFile('tg')), { recursive: true });
    fs.writeFileSync(stateFile('tg'), JSON.stringify({ version: 1, processed: { 'old.md': -30 * 24 * 60 * MIN }, sessions: { 'old.md': 'tg-old' } }));
    clock.t = 0;
    const { opened, winMan, pass } = setup({ clock });
    await pass(MIN); await pass(MIN); await pass(MIN);
    expect(opened).toEqual([]);
    expect(winMan.isInboxSessionLive).not.toHaveBeenCalled();
  });

  it('a state file of the previous version (no sessions, no retried) is read and nothing breaks', async () => {
    fs.mkdirSync(path.dirname(stateFile('tg')), { recursive: true });
    fs.writeFileSync(stateFile('tg'), JSON.stringify({ version: 1, processed: { 'a.md': -20 * MIN } }));
    put('a.md');
    const { opened, pass } = setup();
    await pass(MIN); await pass(MIN); await pass(MIN);
    // имя сессии неизвестно — проверить живое окно нечем, повтора нет; заново файл тоже не открывается
    expect(opened).toEqual([]);
  });

  it('no isInboxSessionLive in winMan: a retry is skipped, not guessed', async () => {
    const { opened, pass, openFirst } = setup({ live: null });
    put('a.md');
    await openFirst();
    await pass(11 * MIN);
    await pass(1000);
    expect(opened).toHaveLength(1);
  });

  it('a state file without retries is written exactly as before', async () => {
    const { openFirst } = setup();
    put('a.md');
    await openFirst();
    const saved = JSON.parse(fs.readFileSync(stateFile('tg'), 'utf8'));
    expect(Object.keys(saved).sort()).toEqual(['processed', 'sessions', 'version']);
  });

  it('the file left the root while the retry waited in the queue: no launch, no mark', async () => {
    const io = { ...defaultFs, fileExists: () => false };
    const { opened, logged, pass, openFirst } = setup({ io });
    put('a.md');
    await openFirst();
    await pass(11 * MIN);
    await pass(1000);
    expect(opened).toHaveLength(1);
    expect(logged).toContain('[inbox:tg] a.md: left the inbox or is too old while queued, no retry');
    expect(JSON.parse(fs.readFileSync(stateFile('tg'), 'utf8')).retried).toBeUndefined();
  });

  it('the day limit is rechecked at the queue, not only when planned', async () => {
    const clock = { t: 0 };
    const io = { ...defaultFs, fileExists: () => { clock.t += 25 * 60 * MIN; return true; } };
    const { opened, pass, openFirst } = setup({ io, clock });
    put('a.md');
    await openFirst();
    await pass(11 * MIN);
    await pass(1000);
    expect(opened).toHaveLength(1);
  });

  it('the mark could not be saved: no launch now (a restart would repeat it), a minute later it is tried again', async () => {
    let failing = false;
    const io = {
      ...defaultFs,
      writeState(file, state) {
        if (failing) throw new Error('disk full');
        defaultFs.writeState(file, state);
      },
    };
    const { opened, logged, pass, openFirst } = setup({ io });
    put('a.md');
    await openFirst();
    failing = true;
    await pass(11 * MIN);
    await pass(1000);
    await pass(10 * 1000);
    expect(opened).toHaveLength(1);
    expect(logged).toContain('error: [inbox:tg] a.md: retry skipped, the mark could not be saved');
    expect(logged.filter(l => l.includes('retry skipped'))).toHaveLength(1);
    failing = false;
    await pass(2 * MIN);
    await pass(1000);
    expect(opened).toHaveLength(2);
    await pass(30 * MIN);
    expect(opened).toHaveLength(2);
  });

  it('a failed window lookup does not spend the only retry', async () => {
    const { winMan, opened, logged, pass, openFirst } = setup();
    put('a.md');
    await openFirst();
    winMan.isInboxSessionLive.mockImplementation(() => { throw new Error('windows are not readable'); });
    await pass(11 * MIN);
    await pass(1000);
    expect(opened).toHaveLength(1);
    expect(logged.some(l => l.includes('cannot check session'))).toBe(true);
    expect(JSON.parse(fs.readFileSync(stateFile('tg'), 'utf8')).retried).toBeUndefined();
    winMan.isInboxSessionLive.mockImplementation(() => false);
    await pass(2 * MIN);
    await pass(1000);
    expect(opened).toHaveLength(2);
  });

  it('empty launchInboxSpec.args: a skill inbox does not start and marks nothing as opened', async () => {
    const { opened, logged, pass } = setup({ claudeExtra: { launchInboxSpec: { args: [] } } });
    put('a.md');
    await pass(); await pass(); await pass();
    expect(opened).toEqual([]);
    expect(logged).toContain('warn: [inbox:tg] not started: claudeWt.launchInboxSpec.args is empty or has no {specB64}');
    expect(fs.existsSync(stateFile('tg'))).toBe(false);
  });

  it('a launchInboxSpec without {specB64} does not start a skill inbox either', async () => {
    const { opened, logged, pass } = setup({ claudeExtra: { launchInboxSpec: { args: ['ssh', 'host'] } } });
    put('a.md');
    await pass(); await pass(); await pass();
    expect(opened).toEqual([]);
    expect(logged).toContain('warn: [inbox:tg] not started: claudeWt.launchInboxSpec.args is empty or has no {specB64}');
  });

  it('empty launchInboxSpec.args does not touch a script inbox', async () => {
    const { opened, openFirst } = setup({ inbox: { skill: '', script: '.scripts/x' }, claudeExtra: { launchInboxSpec: { args: [] } } });
    put('a.md');
    await openFirst();
    expect(opened).toHaveLength(1);
  });

  it('the retry of a suffixed session keeps the canonical name without the suffix', async () => {
    const { opened, pass, openFirst } = setup({ inbox: { sessionName: 'yesterday-fixed', once: true } });
    put('a.md');
    put('b.md');
    await openFirst();
    await openFirst();
    expect(opened.map(r => r.name)).toEqual(['yesterday-fixed', 'yesterday-fixed-2']);
    await pass(11 * MIN);
    await pass(1000);
    const retries = opened.slice(2);
    expect(retries.map(r => [r.name, r.canonicalName])).toEqual([
      ['yesterday-fixed', 'yesterday-fixed'],
      ['yesterday-fixed-2', 'yesterday-fixed'],
    ]);
  });
});

