import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createBellMailStore } from './bell-mail.js';
import { registerServiceShutdown } from './shutdown.js';
import { taskbarHideCommands } from '../commands/taskbar-hide-commands.js';

const SID = 'a0000000-0000-4000-8000-000000000001';
const NEXT = 'a0000000-0000-4000-8000-000000000002';
const LETTER = 'b0000000-0000-4000-8000-000000000001';
const LETTER2 = 'b0000000-0000-4000-8000-000000000002';
const A = 'c0000000-0000-4000-8000-000000000001';
const B = 'c0000000-0000-4000-8000-000000000002';
const HASH = 'f'.repeat(64);
const NEW_HASH = 'e'.repeat(64);
const START = 1_800_000_000_000;
const request = (operation, fields) => ({ operation, sessionId: SID, ...fields });
const prepare = (attemptId = A, letterId = LETTER) => request('prepare', { letterId, attemptId, promptHash: HASH });
const act = (attemptId = A, letterId = LETTER, turnId = 'turn-a') => ({
  ...prepare(attemptId, letterId), operation: 'activate', turnId,
});
const human = (turnId = 'turn-a') => request('human', { turnId });
const cancel = (attemptId = A) => request('cancel', { letterId: LETTER, attemptId });
const match = (pid, titleKey) => ({ pid, titleKey });

function gate() {
  let open;
  const promise = new Promise(resolve => { open = resolve; });
  return { promise, open };
}

let dir, file, now, titles, stores;
beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'bell-mail-'));
  file = path.join(dir, '.wezterm-bell-mail');
  now = START;
  titles = new Map([[SID, match(42, 'co-mail')], [NEXT, match(43, 'co-next')]]);
  stores = [];
});
afterEach(async () => {
  await Promise.allSettled(stores.map(store => store.stop()));
  await fs.rm(dir, { recursive: true, force: true });
});

function create(options) {
  const store = createBellMailStore({ file, now: () => now, resolveTitles: () => titles, log: () => {}, ...options });
  stores.push(store);
  return store;
}

async function start(options) {
  const store = create(options);
  await store.start();
  return store;
}

const read = () => fs.readFile(file, 'utf8');
const loud = () => expect(read()).rejects.toMatchObject({ code: 'ENOENT' });
const row = (expires = START + 300_000) => `${expires}\t${SID}\t42\tco-mail\n`;

describe('bell-mail state', () => {
  it('prepares without muting and publishes only on a matching attempt', async () => {
    const store = await start();
    expect(await store.apply(prepare())).toEqual({
      ok: true, operation: 'prepare', sessionId: SID, letterId: LETTER, attemptId: A, state: 'pending', applied: true,
    });
    await loud();
    expect(await store.apply(act())).toEqual({
      ok: true, operation: 'activate', sessionId: SID, letterId: LETTER, attemptId: A,
      turnId: 'turn-a', state: 'active', applied: true,
    });
    expect(await read()).toBe(`# wezterm-bell-mail 1 ${START}\n` + row());
  });

  it.each([
    ['wrong attempt', { attemptId: B }],
    ['wrong letter', { letterId: LETTER2 }],
    ['wrong hash', { promptHash: NEW_HASH }],
  ])('treats an activate with %s as human and clears existing mute', async (_case, fields) => {
    const store = await start();
    await store.apply(prepare());
    await store.apply(act());
    expect(await store.apply({ ...act(), ...fields })).toMatchObject({
      ok: true, state: 'loud', applied: false, reason: 'unconfirmed',
    });
    await loud();
  });

  it('keeps a human turn loud across different turns and in both arrival orders', async () => {
    const store = await start();
    await store.apply(prepare());
    await store.apply(act());
    expect(await store.apply(human())).toMatchObject({ applied: true, state: 'loud' });
    await loud();
    await store.apply(human('later-human'));
    await store.apply(prepare(B));
    expect(await store.apply(act(B))).toMatchObject({ state: 'loud', applied: false });
    await loud();
  });

  it('retires all attempts prepared before human and allows newly prepared different turns', async () => {
    const store = await start();
    await store.apply(prepare());
    await store.apply(prepare(B, LETTER2));
    await store.apply(human('human-b'));
    expect(await store.apply(act())).toMatchObject({ applied: false });
    expect(await store.apply(prepare())).toMatchObject({ applied: false });
    expect(await store.apply(act(B, LETTER2, 'queued-turn'))).toMatchObject({ applied: false });
    const attemptId = 'c0000000-0000-4000-8000-000000000003';
    await store.apply(prepare(attemptId));
    expect(await store.apply(act(attemptId, LETTER, 'next-turn'))).toMatchObject({ applied: true });
  });

  it('ignores an exact consumed ACT before and after human and across a different active letter', async () => {
    const store = await start();
    await store.apply(prepare());
    await store.apply(act());
    await store.apply(prepare(B, LETTER2));
    expect(await store.apply(act())).toMatchObject({ applied: false, reason: 'duplicate' });
    expect(await store.apply(act(B, LETTER2, 'turn-b'))).toMatchObject({ applied: true });
    const active = await read();
    expect(await store.apply(act())).toMatchObject({ applied: false, reason: 'duplicate' });
    expect(await read()).toBe(active);
    await store.apply(human());
    const attemptId = 'c0000000-0000-4000-8000-000000000003';
    await store.apply(prepare(attemptId));
    expect(await store.apply(act())).toMatchObject({ applied: false, state: 'loud', reason: 'duplicate' });
    await loud();
    expect(await store.apply(act(attemptId, LETTER, 'after-human'))).toMatchObject({ applied: true });
  });

  it('tombstones cancel-before-prepare and leaves a later attempt and its active mute alone', async () => {
    const store = await start();
    await store.apply(cancel());
    expect(await store.apply(prepare())).toMatchObject({ applied: false });
    await store.apply(prepare(B));
    await store.apply(cancel());
    expect(await store.apply(act(B))).toMatchObject({ applied: true });
    await store.apply(cancel(B));
    expect(await read()).toContain(row());
  });

  it('retains parallel preparations of distinct letters', async () => {
    const store = await start();
    await Promise.all([store.apply(prepare()), store.apply(prepare(B, LETTER2))]);
    expect(await store.apply(act())).toMatchObject({ applied: true });
    expect(await store.apply(act(B, LETTER2))).toMatchObject({ applied: true });
  });

  it('keeps the first prepare hash and TTL', async () => {
    const store = await start();
    await store.apply(prepare());
    now += 1_799_999;
    expect(await store.apply(prepare())).toMatchObject({ applied: true });
    expect(await store.apply({ ...prepare(), promptHash: NEW_HASH })).toMatchObject({ applied: false });
    now += 1;
    expect(await store.apply(act())).toMatchObject({ applied: false });
    expect(await store.apply(prepare())).toMatchObject({ applied: false });
    await loud();
  });

  it('expires individual active rows even after an exact ACT replay', async () => {
    const store = await start();
    await store.apply(prepare());
    await store.apply(act());
    now += 10_000;
    await store.apply({ ...prepare(B, LETTER2), sessionId: NEXT });
    await store.apply({ ...act(B, LETTER2), sessionId: NEXT });
    now = START + 299_999;
    expect(await store.apply(act())).toMatchObject({ applied: false });
    expect(await read()).toContain(row());
    now++;
    await store.refresh();
    expect(await read()).toBe(`# wezterm-bell-mail 1 ${now}\n${START + 310_000}\t${NEXT}\t43\tco-next\n`);
  });

  it('retires a previous UUID until restart even when the window still has the old PID and title', async () => {
    const store = await start();
    await store.apply(prepare());
    await store.apply(act());
    await store.apply(prepare(B, LETTER2));
    expect(await store.apply(request('retire', { movedTo: NEXT }))).toEqual({
      ok: true, operation: 'retire', sessionId: SID, movedTo: NEXT, applied: true, state: 'loud',
    });
    await loud();
    expect(await store.apply(act())).toMatchObject({ applied: false, reason: 'duplicate' });
    expect(await store.apply(act(B, LETTER2))).toMatchObject({ applied: false, reason: 'unconfirmed' });
    expect(await store.apply(prepare(B, LETTER2))).toMatchObject({ applied: false });
    await loud();
    await store.apply({ ...prepare(), sessionId: NEXT });
    expect(await store.apply({ ...act(), sessionId: NEXT })).toMatchObject({ applied: true });
  });
});

describe('bell-mail writer', () => {
  it('declines unavailable, unknown, and unsafe window mappings', async () => {
    const store = create();
    expect(await store.apply(prepare())).toMatchObject({ applied: false });
    await store.start();
    titles.clear();
    await store.apply(prepare());
    expect(await store.apply(act())).toMatchObject({ state: 'loud', applied: false });
    titles.set(SID, match(0, 'bad\tkey'));
    await store.apply(prepare(B));
    expect(await store.apply(act(B))).toMatchObject({ state: 'loud', applied: false });
    await loud();
  });

  it('awaits the write before ack and drains in-flight work before shutdown removes it', async () => {
    const entered = gate();
    const unblock = gate();
    const store = await start({ write: async (target, text) => {
      entered.open();
      await unblock.promise;
      await fs.writeFile(target, text);
    } });
    await store.apply(prepare());
    const ack = vi.fn();
    const activation = store.apply(act()).then(ack);
    await entered.promise;
    expect(ack).not.toHaveBeenCalled();
    const stopped = store.stop();
    const queued = store.apply(prepare(B));
    unblock.open();
    await Promise.all([activation, stopped]);
    expect(await queued).toMatchObject({ applied: false });
    await store.refresh();
    await loud();
  });

  it('taskbar-release drains queued mail publication before replying, then disables the writer', async () => {
    const entered = gate();
    const unblock = gate();
    const store = await start({ write: async (target, text) => {
      entered.open();
      await unblock.promise;
      await fs.writeFile(target, text);
    } });
    const releaseButtons = vi.fn(() => 2);
    const run = taskbarHideCommands({
      service: { startedAt: START, release: releaseButtons }, bellMail: store, log: vi.fn(),
    })['claude-taskbar-release'];
    await store.apply(prepare());
    const first = store.apply(act());
    await entered.promise;
    const queued = store.apply(prepare(B));
    const reply = vi.fn();
    const release = run({ startedAt: START }).then(reply);
    expect(releaseButtons).toHaveBeenCalledOnce();
    expect(reply).not.toHaveBeenCalled();
    unblock.open();
    await first;
    expect(await queued).toMatchObject({ applied: false });
    await release;
    expect(reply).toHaveBeenCalledWith({ ok: true, shown: 2 });
    await loud();
    expect(await store.apply(prepare(B))).toMatchObject({ applied: false });
  });

  it('signal shutdown exits only after an in-flight write has been cleared', async () => {
    const entered = gate();
    const unblock = gate();
    const store = await start({ write: async (target, text) => {
      entered.open();
      await unblock.promise;
      await fs.writeFile(target, text);
    } });
    const handlers = new Map();
    const exit = vi.fn();
    registerServiceShutdown({ stop: store.stop, log: vi.fn(), proc: { on: (signal, fn) => handlers.set(signal, fn), exit } });
    await store.apply(prepare());
    const activation = store.apply(act());
    await entered.promise;
    const stopped = handlers.get('SIGTERM')();
    handlers.get('SIGINT')();
    expect(exit).not.toHaveBeenCalled();
    unblock.open();
    await Promise.all([activation, stopped]);
    expect(exit).toHaveBeenCalledExactlyOnceWith(0);
    await loud();
  });

  it('removes previous publication on write failure and does not resurrect the failed activation', async () => {
    let fail = false;
    const log = vi.fn();
    const store = await start({ log, write: (target, text) => {
      if (fail) throw Object.assign(new Error('unwritable'), { code: 'EIO' });
      return fs.writeFile(target, text);
    } });
    await store.apply(prepare());
    await store.apply(act());
    await store.apply(prepare(B));
    fail = true;
    expect(await store.apply(act(B))).toMatchObject({ ok: false, applied: false });
    await loud();
    fail = false;
    await store.refresh();
    await loud();
    expect(log).toHaveBeenCalledTimes(1);
  });

  it('keeps the original disk expiry if a human clear cannot unlink the list', async () => {
    const log = vi.fn();
    let denyUnlink = false;
    const store = await start({ log, remove: target => {
      if (denyUnlink) throw new Error('access denied');
      return fs.rm(target, { force: true });
    } });
    await store.apply(prepare());
    await store.apply(act());
    now += 30_000;
    denyUnlink = true;
    expect(await store.apply(human())).toMatchObject({ ok: false, applied: false, state: 'loud' });
    expect(await store.apply(act())).toMatchObject({ applied: false, reason: 'duplicate' });
    expect(await read()).toBe(`# wezterm-bell-mail 1 ${START}\n` + row(START + 300_000));
    await store.refresh();
    expect(log).toHaveBeenCalledTimes(1);
    denyUnlink = false;
    await store.refresh();
    await loud();
  });

  it('replaces a renamed key and removes a dead window on the next refresh', async () => {
    const store = await start();
    await store.apply(prepare());
    await store.apply(act());
    titles.set(SID, match(42, 'renamed'));
    await store.refresh();
    expect(await read()).not.toContain('co-mail');
    expect(await read()).toContain('renamed');
    titles.delete(SID);
    await store.refresh();
    await loud();
  });

  it('only the owner can clear a stale file or release ownership to a later writer', async () => {
    await fs.writeFile(file, 'paper from an abrupt stop');
    const first = await start();
    await loud();
    await first.apply(prepare());
    await first.apply(act());
    const current = await read();
    const second = await start();
    expect(await second.apply(prepare())).toMatchObject({ applied: false });
    await second.refresh();
    await second.stop();
    expect(await read()).toBe(current);
    await first.stop();
    await loud();
    expect(await (await start()).apply(prepare())).toMatchObject({ applied: true });
  });

  it('leaves invalid owner records and their publication alone', async () => {
    await fs.mkdir(file + '.lock');
    await fs.writeFile(path.join(file + '.lock', 'owner.json'), '{');
    await fs.writeFile(file, 'existing publication');
    const store = await start();
    expect(await store.apply(prepare())).toMatchObject({ applied: false });
    await store.stop();
    expect(await read()).toBe('existing publication');
  });

  it('excludes a different live process and lets just one contender reclaim its dead owner record', async () => {
    const module = new URL('./bell-mail.js', import.meta.url).href;
    const code = `
      import { createBellMailStore } from ${JSON.stringify(module)};
      const store = createBellMailStore({
        file: process.argv[1],
        now: () => ${START},
        resolveTitles: () => new Map([[${JSON.stringify(SID)}, { pid: 42, titleKey: 'co-mail' }]]),
        log: console.error,
      });
      if (!await store.start()) throw new Error('fixture did not acquire the lock');
      await store.apply(${JSON.stringify(prepare())});
      if (!(await store.apply(${JSON.stringify(act())})).applied) throw new Error('fixture could not publish');
      console.log('armed');
      setInterval(() => {}, 1000);
    `;
    const child = spawn(process.execPath, ['--input-type=module', '-e', code, file], {
      stdio: ['ignore', 'pipe', 'inherit'],
    });
    const exited = once(child, 'exit');
    try {
      const output = await Promise.race([once(child.stdout, 'data'), exited]);
      expect(String(output[0]).trim()).toBe('armed');
      expect(await read()).toContain(row());
      expect(await (await start()).apply(prepare())).toMatchObject({ applied: false });
    } finally {
      child.kill('SIGKILL');
      await exited;
    }
    const before = await read();
    expect(before).toContain(row());
    const contenders = [create(), create()];
    const results = await Promise.all(contenders.map(store => store.start()));
    expect(results.filter(Boolean)).toHaveLength(1);
    await loud();
    const winner = contenders[results.indexOf(true)];
    expect(await winner.apply(prepare())).toMatchObject({ applied: true });
  });
});
