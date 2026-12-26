import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { startInboxes, defaultFs } from './telegram-inbox.js';

let root;
let dir;
let statePath;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-inbox-'));
  dir = path.join(root, 'incoming-telegram');
  fs.mkdirSync(path.join(dir, 'processed'), { recursive: true });
  statePath = path.join(root, 'state', 'claude-wt.json');
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

function setup({ inbox = {}, clock = { t: 0 }, extra = {}, telegram = undefined, deps = {} } = {}) {
  const logged = [];
  const opened = [];
  const winMan = {
    // `extra` читается на каждом проходе: тест может поменять его на ходу.
    getClaudeWtConfig: () => ({
      statePath,
      // telegram — обычный элемент `inboxes`, первым; `extra.inboxes` — остальные.
      ...extra,
      inboxes: [
        ...(telegram === null ? [] : [{
          name: 'telegram',
          enabled: true,
          dir,
          cwd: '/home/popstas/projects/text/obsidian/ExpertizeMe',
          script: '.scripts/telegram-incoming',
          fileDir: 'files/incoming-telegram',
          settleMs: 0,
          gapMs: 0,
          ...inbox,
        }]),
        ...(extra.inboxes ?? []),
      ],
    }),
    openInboxSession: vi.fn(async (req) => {
      opened.push(req);
      return { ok: true, action: 'spawn', sessionName: req.name, focused: true };
    }),
  };
  // Таймер цикла — ручной: тест сам решает, когда отработает отложенный loop.
  const timers = new Map();
  let timerId = 0;
  const watcher = startInboxes({
    winMan,
    log: (msg, level) => logged.push(level ? `${level}: ${msg}` : msg),
    deps: {
      autostart: false,
      now: () => clock.t,
      sleep: async () => {},
      schedule: (fn, ms) => { timers.set(++timerId, { fn, ms }); return timerId; },
      cancel: id => timers.delete(id),
      ...deps,
    },
  });
  // Выполнить отложенный проход цикла (как это сделал бы setTimeout).
  const runScheduled = async () => {
    const [id, { fn }] = [...timers.entries()].pop();
    timers.delete(id);
    fn();
    clock.t += 1000;
    await watcher.idle();
  };
  // Проход и дождаться очереди: файл открывается на втором проходе (первый
  // только запоминает размер).
  const pass = async () => {
    watcher.tick();
    clock.t += 1000;
    await watcher.idle();
  };
  return { watcher, winMan, opened, logged, pass, timers, runScheduled };
}

const put = (name, text = 'hello') => fs.writeFileSync(path.join(dir, name), text);

describe('startInboxes', () => {
  it('opens each new file once, with vault-relative path and tg- name', async () => {
    const { opened, pass } = setup();
    put('2026-11-05-msg.md');
    await pass();
    expect(opened).toEqual([]);
    await pass();
    await pass();
    expect(opened).toEqual([{
      file: 'files/incoming-telegram/2026-11-05-msg.md',
      name: 'tg-2026-11-05-msg',
      cwd: '/home/popstas/projects/text/obsidian/ExpertizeMe',
      script: '.scripts/telegram-incoming',
      terminal: '',
      background: true,
    }]);
  });

  it('background: false из конфига доходит до openInboxSession', async () => {
    const { opened, pass } = setup({ inbox: { background: false } });
    put('a.md');
    await pass(); await pass(); await pass();
    expect(opened.map(r => r.background)).toEqual([false]);
  });

  it('claudeWt.inboxBackground действует на следующий файл без перезапуска', async () => {
    const extra = { inboxBackground: false };
    const { opened, pass } = setup({ extra });
    put('a.md');
    await pass(); await pass(); await pass();
    extra.inboxBackground = true;
    put('b.md');
    await pass(); await pass(); await pass();
    expect(opened.map(r => r.background)).toEqual([false, true]);
  });

  it('markBackground службы доходит до openInboxSession только у inbox со skill', async () => {
    const markBackground = () => {};
    const { opened, pass } = setup({
      inbox: { script: '', skill: 's' },
      extra: { launchInboxSpec: { args: ['{specB64}'] } },
      deps: { markBackground },
    });
    put('a.md');
    await pass(); await pass(); await pass();
    expect(opened.map(r => r.markBackground)).toEqual([markBackground]);
  });

  it('does not reopen after a restart: the state file remembers', async () => {
    put('a.md');
    const clock = { t: 0 };
    const first = setup({ clock });
    await first.pass();
    await first.pass();
    expect(first.opened.map(r => r.name)).toEqual(['tg-a']);
    first.watcher.stop();

    put('b.md');
    const second = setup({ clock });
    await second.pass();
    await second.pass();
    await second.pass();
    expect(second.opened.map(r => r.name)).toEqual(['tg-b']);
    expect(second.logged).toContain('[inbox:telegram] skip a.md: already opened');
    const saved = JSON.parse(fs.readFileSync(path.join(root, 'state', 'telegram-inbox.json'), 'utf8'));
    expect(Object.keys(saved.processed).sort()).toEqual(['a.md', 'b.md']);
  });

  it('names sessions by the template and numbers a repeat, across a restart too', async () => {
    const inbox = { sessionName: '{user}-tg-{date}' };
    const clock = { t: 0 };
    put('2026-11-06_06-04-22_Olgazdez_424254.md');
    put('2026-11-06_07-00-00_Olgazdez_424255.md');
    const first = setup({ inbox, clock });
    await first.pass();
    await first.pass();
    expect(first.opened.map(r => r.name)).toEqual(['Olgazdez-tg-2026-11-06', 'Olgazdez-tg-2026-11-06-2']);
    expect(first.logged).toContain(
      '[inbox:telegram] open 2026-11-06_07-00-00_Olgazdez_424255.md as Olgazdez-tg-2026-11-06-2 '
      + '(files/incoming-telegram/2026-11-06_07-00-00_Olgazdez_424255.md)',
    );
    first.watcher.stop();

    put('2026-11-06_08-00-00_Olgazdez_424256.md');
    put('2026-11-07_08-00-00_Olgazdez_424257.md');
    const second = setup({ inbox, clock });
    await second.pass();
    await second.pass();
    expect(second.opened.map(r => r.name)).toEqual(['Olgazdez-tg-2026-11-06-3', 'Olgazdez-tg-2026-11-07']);
    const saved = JSON.parse(fs.readFileSync(path.join(root, 'state', 'telegram-inbox.json'), 'utf8'));
    expect(saved.sessions['2026-11-06_08-00-00_Olgazdez_424256.md']).toBe('Olgazdez-tg-2026-11-06-3');
  });

  it('sessionNameByUser с {task}: id задачи из текста файла, повтор с номером', async () => {
    const inbox = { sessionName: '{user}-tg-{date}', sessionNameByUser: { planfix_bot: 'planfix-{task}-{date}' } };
    const link = id => `Ссылка на комментарий: https://tagilcity.planfix.com/task/${id}/?comment=1\n`;
    put('2026-11-24_05-43-25_planfix_bot_427941.md', link(933149));
    put('2026-11-24_06-16-02_planfix_bot_427945.md', link(933149));
    put('2026-11-24_06-20-00_planfix_bot_427946.md', 'Ссылка на контакт: https://tagilcity.planfix.com/contact/5/');
    put('2026-11-24_06-30-21_alexiapost_427947.md', link(1));
    const { opened, logged, pass } = setup({ inbox });
    await pass();
    await pass();
    expect(opened.map(r => r.name)).toEqual([
      'planfix-933149-2026-11-24',
      'planfix-933149-2026-11-24-2',
      'planfix_bot-tg-2026-11-24',
      'alexiapost-tg-2026-11-24',
    ]);
    expect(logged.some(l => l.startsWith('warn: [inbox:telegram] 2026-11-24_06-20-00_planfix_bot_427946.md:')
      && l.includes('no task link'))).toBe(true);
  });

  it('a file that does not fit the template opens as tg-<name>, with a warning', async () => {
    put('note.md');
    const { opened, logged, pass } = setup({ inbox: { sessionName: '{user}-tg-{date}' } });
    await pass();
    await pass();
    expect(opened.map(r => r.name)).toEqual(['tg-note']);
    expect(logged.some(l => l.startsWith('warn: [inbox:telegram] note.md:') && l.includes('does not match'))).toBe(true);
  });

  it('forgets an issued session name together with its file', async () => {
    const day = 24 * 60 * 60 * 1000;
    const inbox = { sessionName: '{user}-tg-{date}' };
    const clock = { t: 0 };
    const file = '2026-11-06_06-04-22_Olgazdez_424254.md';
    put(file);
    const { pass } = setup({ inbox, clock });
    await pass();
    await pass();
    fs.renameSync(path.join(dir, file), path.join(dir, 'processed', file));
    clock.t += 2 * day;
    await pass();
    const saved = JSON.parse(fs.readFileSync(path.join(root, 'state', 'telegram-inbox.json'), 'utf8'));
    expect(saved.processed).toEqual({});
    expect(saved.sessions).toEqual({});
  });

  it('treats files already lying there at start as new, opening them one by one', async () => {
    put('1.md'); put('2.md'); put('3.md');
    const { winMan, opened, logged, pass } = setup();
    let inFlight = 0;
    let maxInFlight = 0;
    winMan.openInboxSession.mockImplementation(async (req) => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise(r => setTimeout(r, 5));
      inFlight -= 1;
      opened.push(req);
      return { ok: true, focused: true };
    });
    await pass();
    await pass();
    expect(opened.map(r => r.name)).toEqual(['tg-1', 'tg-2', 'tg-3']);
    expect(maxInFlight).toBe(1);
    expect(logged).toContain('warn: [inbox:telegram] 3 files queued, opening one by one');
  });

  it('ignores syncthing temp, conflict copies, hidden files and processed/', async () => {
    put('.syncthing.x.md.tmp'); put('~syncthing~y.md.tmp'); put('z.sync-conflict-20261105-1-AAA.md');
    put('.hidden.md');
    fs.writeFileSync(path.join(dir, 'processed', 'old.md'), 'x');
    const { opened, logged, pass } = setup();
    await pass();
    await pass();
    await pass();
    expect(opened).toEqual([]);
    // Временные syncthing — молча, остальные — строкой с причиной.
    expect(logged.filter(l => l.includes('skip')).sort()).toEqual([
      '[inbox:telegram] skip .hidden.md: hidden or syncthing temp file',
      '[inbox:telegram] skip z.sync-conflict-20261105-1-AAA.md: syncthing conflict copy',
    ]);
  });

  it('waits while the file keeps growing', async () => {
    const { opened, pass } = setup({ inbox: { settleMs: 1500 } });
    put('grow.md', 'a');
    await pass();
    put('grow.md', 'ab');
    await pass();
    await pass();
    expect(opened).toEqual([]);
    await pass();
    expect(opened.map(r => r.name)).toEqual(['tg-grow']);
  });

  it('does nothing when disabled, and says what is missing when misconfigured', async () => {
    put('a.md');
    const off = setup({ inbox: { enabled: false } });
    await off.pass(); await off.pass();
    expect(off.opened).toEqual([]);
    expect(off.logged).toEqual([]);

    const bad = setup({ inbox: { cwd: '' } });
    await bad.pass(); await bad.pass();
    expect(bad.opened).toEqual([]);
    expect(bad.logged).toEqual(['warn: [inbox:telegram] not started: claudeWt.inboxes[telegram].cwd is not set']);
  });

  it('a failed launch is logged and not retried at once', async () => {
    put('a.md');
    const { winMan, logged, pass } = setup();
    winMan.openInboxSession.mockResolvedValue({ ok: false, reason: 'claudeWt.launchInbox.args is empty' });
    await pass(); await pass(); await pass(); await pass();
    expect(winMan.openInboxSession).toHaveBeenCalledTimes(1);
    expect(logged).toContain('error: [inbox:telegram] failed to open a.md: claudeWt.launchInbox.args is empty (marked as opened, retried once in 10 min if the file stays)');
  });

  it('a file that vanishes between readdir and stat does not break the pass', () => {
    put('keep.md');
    const realStat = fs.statSync;
    const spy = vi.spyOn(fs, 'statSync').mockImplementation((p, ...rest) => {
      if (String(p).endsWith('keep.md')) {
        const e = new Error('ENOENT: no such file'); e.code = 'ENOENT'; throw e;
      }
      return realStat(p, ...rest);
    });
    put('other.md');
    try {
      const names = defaultFs.listDir(dir).filter(e => e.isFile).map(e => e.name);
      expect(names).toEqual(['other.md']);
    } finally {
      spy.mockRestore();
    }
  });

  it('при отсеянном повторе пишет ошибку один раз, а не на каждом проходе', async () => {
    const { logged, pass } = setup({ extra: { inboxes: [{ name: 'email', enabled: true, dir, cwd: '/v', script: '.scripts/email-incoming' }] } });
    await pass(); await pass(); await pass();
    expect(logged.filter(l => l.startsWith('error: [inbox]'))).toEqual([
      `error: [inbox] claudeWt.inboxes[email]: dir ${dir} is already watched by claudeWt.inboxes[telegram], skipped`,
    ]);
  });
});

describe('startInboxes: несколько inbox', () => {
  let mailDir;
  beforeEach(() => {
    mailDir = path.join(root, 'incoming-email');
    fs.mkdirSync(path.join(mailDir, 'processed'), { recursive: true });
  });

  const emailInbox = () => ({
    name: 'email',
    enabled: true,
    dir: mailDir,
    cwd: '/home/popstas/projects/text/obsidian/ExpertizeMe',
    script: '.scripts/email-incoming',
    fileDir: 'files/incoming-email',
    sessionName: '{user}-mail-{date}',
    settleMs: 0,
    gapMs: 0,
  });

  it('каждый inbox — своя папка, свой скрипт, свой файл состояния и своя строка журнала', async () => {
    const { opened, logged, pass } = setup({ extra: { inboxes: [emailInbox()] } });
    put('a.md');
    fs.writeFileSync(path.join(mailDir, '2026-11-21_18-40-12_wyrtensi_123.md'), 'mail');
    fs.writeFileSync(path.join(mailDir, 'odd.md'), 'mail');
    await pass(); await pass(); await pass();
    expect(opened.map(r => [r.name, r.script, r.file])).toEqual([
      ['tg-a', '.scripts/telegram-incoming', 'files/incoming-telegram/a.md'],
      ['wyrtensi-mail-2026-11-21', '.scripts/email-incoming', 'files/incoming-email/2026-11-21_18-40-12_wyrtensi_123.md'],
      ['email-odd', '.scripts/email-incoming', 'files/incoming-email/odd.md'],
    ]);
    expect(logged).toContain(`[inbox:telegram] watching ${dir} every 3000ms, state: ${path.join(root, 'state', 'telegram-inbox.json')}`);
    expect(logged).toContain(`[inbox:email] watching ${mailDir} every 3000ms, state: ${path.join(root, 'state', 'email-inbox.json')}`);
    const tgState = JSON.parse(fs.readFileSync(path.join(root, 'state', 'telegram-inbox.json'), 'utf8'));
    const mailState = JSON.parse(fs.readFileSync(path.join(root, 'state', 'email-inbox.json'), 'utf8'));
    expect(Object.keys(tgState.processed)).toEqual(['a.md']);
    expect(Object.keys(mailState.processed).sort()).toEqual(['2026-11-21_18-40-12_wyrtensi_123.md', 'odd.md']);
  });

  it('без элемента telegram в конфиге работает один email', async () => {
    const { opened, pass } = setup({ telegram: null, extra: { inboxes: [emailInbox()] } });
    put('a.md');
    fs.writeFileSync(path.join(mailDir, 'm.md'), 'mail');
    await pass(); await pass(); await pass();
    expect(opened.map(r => r.name)).toEqual(['email-m']);
  });

  it('очередь общая: окна разных inbox открываются по одному', async () => {
    const { winMan, opened, pass } = setup({ extra: { inboxes: [emailInbox()] } });
    let inFlight = 0;
    let maxInFlight = 0;
    winMan.openInboxSession.mockImplementation(async (req) => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise(r => setTimeout(r, 5));
      inFlight -= 1;
      opened.push(req);
      return { ok: true, focused: true };
    });
    put('1.md'); put('2.md');
    fs.writeFileSync(path.join(mailDir, '3.md'), 'mail');
    await pass(); await pass();
    expect(opened.map(r => r.name)).toEqual(['tg-1', 'tg-2', 'email-3']);
    expect(maxInFlight).toBe(1);
  });

  it('имя сессии не повторяется между inbox: заголовок окна общий', async () => {
    const { opened, pass } = setup({ inbox: { sessionName: 'same' }, extra: { inboxes: [{ ...emailInbox(), sessionName: 'same' }] } });
    put('a.md');
    fs.writeFileSync(path.join(mailDir, 'b.md'), 'mail');
    await pass(); await pass(); await pass();
    expect(opened.map(r => r.name)).toEqual(['same', 'same-2']);
  });

  it('inbox, убранный из конфига, замолкает', async () => {
    const extra = { inboxes: [emailInbox()] };
    const { opened, logged, pass } = setup({ extra });
    await pass();
    extra.inboxes = [];
    fs.writeFileSync(path.join(mailDir, 'late.md'), 'mail');
    await pass(); await pass(); await pass();
    expect(opened).toEqual([]);
    expect(logged).toContain('[inbox:email] disabled');
  });
});

describe('startInboxes: пауза', () => {
  const stateFile = () => path.join(root, 'state', 'telegram-inbox.json');

  it('does not open files while paused and opens them after resume', async () => {
    const { watcher, opened, pass } = setup();
    watcher.pause();
    put('a.md');
    await pass(); await pass(); await pass();
    expect(opened).toHaveLength(0);
    // Файл, пришедший на паузе, не помечен выданным: потерять его нельзя.
    const processed = fs.existsSync(stateFile()) ? JSON.parse(fs.readFileSync(stateFile(), 'utf8')).processed : {};
    expect(processed).not.toHaveProperty('a.md');
    watcher.resume();
    await pass(); await pass();
    expect(opened.map(r => r.file)).toEqual(['files/incoming-telegram/a.md']);
    expect(Object.keys(JSON.parse(fs.readFileSync(stateFile(), 'utf8')).processed)).toEqual(['a.md']);
  });

  it('does not read config or directories while paused', async () => {
    const { watcher, winMan, pass } = setup();
    winMan.getClaudeWtConfig = vi.fn(winMan.getClaudeWtConfig);
    watcher.pause();
    await pass(); await pass();
    expect(winMan.getClaudeWtConfig).not.toHaveBeenCalled();
    expect(watcher.tick()).toBe(3000);
  });

  it('holds the queue: the window being opened finishes, the rest wait', async () => {
    const { watcher, winMan, opened, pass } = setup();
    winMan.openInboxSession.mockImplementation(async (req) => {
      opened.push(req);
      if (opened.length === 1) watcher.pause();
      return { ok: true, focused: true };
    });
    put('a.md'); put('b.md');
    await pass(); await pass();
    expect(opened.map(r => r.name)).toEqual(['tg-a']);
    // Ждущий b.md не помечен: его не выдавали.
    expect(Object.keys(JSON.parse(fs.readFileSync(stateFile(), 'utf8')).processed)).toEqual(['a.md']);
    await pass(); await pass();
    expect(opened).toHaveLength(1);
    watcher.resume();
    await watcher.idle();
    expect(opened.map(r => r.name)).toEqual(['tg-a', 'tg-b']);
  });

  it('timed pause expires on the next tick, even after a clock jump (sleep)', async () => {
    const clock = { t: 0 };
    const { watcher, logged, pass } = setup({ clock });
    watcher.pause(10);
    expect(watcher.pauseState()).toEqual({ paused: true, until: 600000 });
    clock.t = 5 * 3600 * 1000; // проспали
    await pass();
    expect(watcher.pauseState()).toEqual({ paused: false, until: null });
    expect(logged).toContain('[inbox] pause expired');
    expect(logged).toContain('[inbox] resumed, 0 files queued');
  });

  it('a timed pause still holds before its deadline', async () => {
    const clock = { t: 0 };
    const { watcher, opened, pass } = setup({ clock });
    watcher.pause(10);
    put('a.md');
    await pass(); await pass(); await pass();
    expect(watcher.pauseState().paused).toBe(true);
    expect(opened).toHaveLength(0);
  });

  it('a new pause replaces the old one; indefinite wins', () => {
    const clock = { t: 0 };
    const { watcher } = setup({ clock });
    watcher.pause(10);
    expect(watcher.pauseState()).toEqual({ paused: true, until: 600000 });
    clock.t = 60000;
    expect(watcher.pause(30)).toEqual({ paused: true, until: 60000 + 1800000 });
    expect(watcher.pauseState().until).toBe(60000 + 1800000);
    expect(watcher.pause()).toEqual({ paused: true, until: null });
    expect(watcher.pauseState()).toEqual({ paused: true, until: null });
    // Срочная пауза поверх бессрочной снова ставит срок.
    expect(watcher.pause(5)).toEqual({ paused: true, until: 60000 + 300000 });
  });

  it('file arriving during pause with settleMs>0 settles and opens after resume', async () => {
    const { watcher, opened, pass } = setup({ inbox: { settleMs: 2000 } });
    watcher.pause();
    put('a.md');
    await pass(); await pass();
    watcher.resume();
    await pass(); await pass(); await pass(); // clock += 1000 на проход
    expect(opened).toHaveLength(1);
  });

  it('reports every change through onPause, resume when not paused is silent', () => {
    const calls = [];
    const clock = { t: 0 };
    const { watcher, logged } = setup({ clock, deps: { onPause: s => calls.push(s) } });
    expect(watcher.resume()).toEqual({ paused: false, until: null });
    expect(calls).toEqual([]);
    expect(logged).toEqual([]);
    watcher.pause();
    expect(watcher.resume()).toEqual({ paused: false, until: null });
    expect(watcher.resume()).toEqual({ paused: false, until: null });
    expect(calls).toEqual([{ paused: true, until: null }, { paused: false, until: null }]);
  });

  it('reports an expiry through onPause', () => {
    const calls = [];
    const clock = { t: 0 };
    const { watcher } = setup({ clock, deps: { onPause: s => calls.push(s) } });
    watcher.pause(1);
    clock.t = 60000;
    watcher.tick();
    expect(calls).toEqual([{ paused: true, until: 60000 }, { paused: false, until: null }]);
  });

  it('a throwing onPause does not stop the queue or the pause itself', async () => {
    const { watcher, opened, logged, pass } = setup({ deps: { onPause: () => { throw new Error('boom'); } } });
    expect(watcher.pause()).toEqual({ paused: true, until: null });
    put('a.md');
    await pass(); await pass();
    expect(opened).toHaveLength(0);
    expect(watcher.resume()).toEqual({ paused: false, until: null });
    await pass(); await pass();
    expect(opened.map(r => r.name)).toEqual(['tg-a']);
    expect(logged.filter(l => l === 'error: [inbox] onPause failed: boom')).toHaveLength(2);
  });

  it('a throwing onPause on resume still starts the held queue', async () => {
    let boom = false;
    const { watcher, winMan, opened, pass } = setup({ deps: { onPause: () => { if (boom) throw new Error('boom'); } } });
    winMan.openInboxSession.mockImplementation(async (req) => {
      opened.push(req);
      if (opened.length === 1) watcher.pause();
      return { ok: true, focused: true };
    });
    put('a.md'); put('b.md');
    await pass(); await pass();
    expect(opened).toHaveLength(1);
    boom = true;
    watcher.resume();
    await watcher.idle();
    expect(opened.map(r => r.name)).toEqual(['tg-a', 'tg-b']);
  });

  it('pause rejects a non-positive or non-finite number and changes nothing', () => {
    const { watcher, logged } = setup();
    for (const bad of [0, -5, NaN, Infinity, '5']) {
      expect(() => watcher.pause(bad)).toThrow(TypeError);
    }
    expect(watcher.pauseState()).toEqual({ paused: false, until: null });
    expect(logged).toEqual([]);
    expect(watcher.pause(null)).toEqual({ paused: true, until: null });
    expect(watcher.pause(undefined)).toEqual({ paused: true, until: null });
  });

  it('pause rejects more than a week and rounds a fractional deadline to whole ms', () => {
    const clock = { t: 1000 };
    const { watcher, logged } = setup({ clock });
    expect(() => watcher.pause(10081)).toThrow(TypeError);
    expect(() => watcher.pause(1e15)).toThrow(TypeError);
    expect(watcher.pauseState()).toEqual({ paused: false, until: null });
    expect(logged).toEqual([]);
    expect(watcher.pause(10080)).toEqual({ paused: true, until: 1000 + 10080 * 60000 });
    const { until } = watcher.pause(0.00001);
    expect(Number.isInteger(until)).toBe(true);
    expect(until).toBe(1001);
    clock.t = 1000.4;
    expect(Number.isInteger(watcher.pause(1.5 / 60000).until)).toBe(true);
  });

  it('resume does not tick inline: it schedules the pass on the loop with delay 0', async () => {
    const { watcher, winMan, timers, opened, pass, runScheduled } = setup();
    watcher.pause();
    put('a.md');
    await pass(); await pass();
    winMan.getClaudeWtConfig = vi.fn(winMan.getClaudeWtConfig);
    watcher.resume();
    expect(winMan.getClaudeWtConfig).not.toHaveBeenCalled();
    expect([...timers.values()].pop().ms).toBe(0);
    await runScheduled(); await runScheduled(); await runScheduled();
    expect(winMan.getClaudeWtConfig).toHaveBeenCalled();
    expect(opened.map(r => r.name)).toEqual(['tg-a']);
  });

  it('resume cancels the pending loop timer before scheduling its own', () => {
    const { watcher, timers } = setup();
    // Первый resume заводит таймер; пауза его не снимает, и второй resume
    // застаёт его на месте — без отмены их стало бы два.
    watcher.pause();
    watcher.resume();
    watcher.pause();
    watcher.resume();
    expect(timers.size).toBe(1);
  });

  it('a throwing config read after resume does not make resume throw: the loop catches it', async () => {
    const { watcher, winMan, logged, runScheduled } = setup();
    watcher.pause();
    winMan.getClaudeWtConfig = () => { throw new Error('config gone'); };
    expect(watcher.resume()).toEqual({ paused: false, until: null });
    await expect(runScheduled()).resolves.toBeUndefined();
    expect(watcher.pauseState()).toEqual({ paused: false, until: null });
    expect(logged.some(l => l.startsWith('error:'))).toBe(false);
  });

  it('a throwing readdir after resume is logged by the loop, resume itself does not throw', async () => {
    const { watcher, logged, runScheduled } = setup({
      deps: { io: { ...defaultFs, listDir: () => { throw new Error('dir gone'); } } },
    });
    watcher.pause();
    expect(() => watcher.resume()).not.toThrow();
    await runScheduled();
    expect(logged.some(l => l.includes('cannot read') && l.includes('dir gone'))).toBe(true);
  });

  it('logs pause and resume lines', () => {
    const { watcher, logged } = setup();
    watcher.pause();
    expect(logged).toContain('[inbox] paused until resumed');
    watcher.pause(30);
    expect(logged.some(l => /^\[inbox\] paused for 30 min \(until \d\d:\d\d\)$/.test(l))).toBe(true);
    watcher.resume();
    expect(logged).toContain('[inbox] resumed, 0 files queued');
  });

  it('the pause is not in the config or state: a fresh watcher starts unpaused', () => {
    const first = setup();
    first.watcher.pause();
    first.watcher.stop();
    expect(setup().watcher.pauseState()).toEqual({ paused: false, until: null });
  });
});

describe('startInboxes: удалённый блок telegramInbox', () => {
  it('предупреждает один раз, а не на каждом проходе; блок не читается', async () => {
    const extra = { telegramInbox: { enabled: true, dir, cwd: '/v', script: '.scripts/telegram-incoming' } };
    const { opened, logged, pass } = setup({ telegram: null, extra });
    put('a.md');
    await pass(); await pass(); await pass();
    expect(logged.filter(l => l.includes('telegramInbox'))).toEqual([
      'warn: [inbox] claudeWt.telegramInbox больше не читается, перенеси в inboxes как name: telegram',
    ]);
    expect(opened).toEqual([]);

    // Убрали блок и вписали снова — предупреждение вернулось.
    delete extra.telegramInbox;
    await pass();
    extra.telegramInbox = {};
    await pass();
    expect(logged.filter(l => l.includes('telegramInbox'))).toHaveLength(2);
  });

  it('без блока предупреждения нет', async () => {
    const { logged, pass } = setup();
    await pass(); await pass();
    expect(logged.filter(l => l.includes('telegramInbox'))).toEqual([]);
  });

  it('элемент telegram работает рядом с оставшимся блоком, блок только предупреждение', async () => {
    const { opened, logged, pass } = setup({ extra: { telegramInbox: { enabled: true } } });
    put('a.md');
    await pass(); await pass(); await pass();
    expect(opened.map(r => r.name)).toEqual(['tg-a']);
    expect(logged.filter(l => l.startsWith('warn: [inbox] claudeWt.telegramInbox'))).toHaveLength(1);
  });
});
