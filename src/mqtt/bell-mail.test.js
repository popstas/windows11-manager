import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createBellMailStore } from './bell-mail.js';
import { registerServiceShutdown } from './shutdown.js';
import { bellMailCommands } from '../commands/bell-mail-commands.js';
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
const prepare = (attemptId = A, letterId = LETTER) => request('prepare', { protocol: 2, generation: 1, letterId, attemptId, promptHash: HASH });
const act = (attemptId = A, letterId = LETTER, turnId = 'turn-a') => ({
  ...prepare(attemptId, letterId), operation: 'activateV2', deadlineAt: now + 750, turnId,
});
const human = (turnId = 'turn-a') => request('human', { turnId });
const cancel = (attemptId = A) => request('cancel', { letterId: LETTER, attemptId });
const match = (pid, titleKey) => ({ pid, titleKey });

function gate() {
  let open;
  const promise = new Promise(resolve => { open = resolve; });
  return { promise, open };
}

function runWorker(code, file) {
  const child = spawn(process.execPath, ['--input-type=module', '-e', code, file], {
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  const exited = once(child, 'exit');
  return {
    line: async () => String((await Promise.race([once(child.stdout, 'data'), exited]))[0]).trim(),
    kill: async () => { child.kill('SIGKILL'); await exited; },
  };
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
  const store = createBellMailStore({ file, now: () => now, listPanes: async pid => [{ pane_id: 7, title: pid === 42 ? 'co-mail' : 'co-next' }], resolveTitles: () => titles, log: () => {}, ...options });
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
const row = (expires = START + 300_000) => `${expires}\t${SID}\t42\t7\tco-mail\n`;

describe('bell-mail state', () => {
  it('prepares without muting and publishes only on a matching attempt', async () => {
    const store = await start();
    expect(await store.apply(prepare())).toEqual({
      ok: true, operation: 'prepare', protocol: 2, generation: 1, sessionId: SID, letterId: LETTER, attemptId: A, state: 'pending', applied: true,
    });
    await loud();
    expect(await store.apply(act())).toEqual({
      ok: true, protocol: 2, generation: 1, operation: 'activateV2', deadlineAt: now + 750, sessionId: SID, letterId: LETTER, attemptId: A,
      turnId: 'turn-a', state: 'active', applied: true,
    });
    expect(await read()).toBe(`# wezterm-bell-mail 2 ${START}\n` + row());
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

  it('treats UUID casing as the same attempt and session while echoing the request spelling', async () => {
    const store = await start();
    await store.apply(prepare());
    const activation = {
      ...act(), sessionId: SID.toUpperCase(), letterId: LETTER.toUpperCase(), attemptId: A.toUpperCase(),
    };
    expect(await store.apply(activation)).toMatchObject({
      applied: true, sessionId: activation.sessionId, letterId: activation.letterId, attemptId: activation.attemptId,
    });
    expect(await store.apply(act())).toMatchObject({ reason: 'duplicate' });
    expect(await store.apply({ ...human('turn-b'), sessionId: SID.toUpperCase() }))
      .toMatchObject({ applied: true, sessionId: SID.toUpperCase() });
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
    expect(await store.apply(act())).toMatchObject({ ok: true, applied: false, reason: 'duplicate' });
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
    expect(await read()).toBe(`# wezterm-bell-mail 2 ${now}\n${START + 310_000}\t${NEXT}\t43\t7\tco-next\n`);
  });

  it('retires a previous UUID until restart even when the window still has the old PID and title', async () => {
    const store = await start();
    await store.apply(prepare());
    await store.apply(act());
    await store.apply(prepare(B, LETTER2));
    expect(await store.apply(request('retire', { movedTo: NEXT }))).toEqual({
      ok: true, operation: 'retire', sessionId: SID, movedTo: NEXT, applied: true, state: 'loud',
    });
    const duplicate = { operation: 'retire', sessionId: SID.toUpperCase(), movedTo: NEXT.toUpperCase() };
    expect(await store.apply(duplicate)).toEqual({ ...duplicate, ok: true, applied: true, state: 'loud' });
    expect(await store.apply(request('retire', { movedTo: 'a0000000-0000-4000-8000-000000000003' })))
      .toMatchObject({ ok: false, applied: false, state: 'loud' });
    expect(await store.apply(duplicate)).toMatchObject({ ok: true, applied: true });
    await loud();
    expect(await store.apply(act())).toMatchObject({ applied: false, reason: 'duplicate' });
    expect(await store.apply(act(B, LETTER2))).toMatchObject({ applied: false, reason: 'unconfirmed' });
    expect(await store.apply(prepare(B, LETTER2))).toMatchObject({ applied: false });
    await loud();
    await store.apply({ ...prepare(), sessionId: NEXT });
    expect(await store.apply({ ...act(), sessionId: NEXT })).toMatchObject({ applied: true });
  });

  it('counts every metadata kind in one budget and waits for the unlink before rejecting', async () => {
    const entered = gate();
    const unblock = gate();
    let onOverflow = false;
    const store = await start({
      maxMetadata: 5,
      remove: async target => {
        if (onOverflow) {
          entered.open();
          await unblock.promise;
        }
        await fs.rm(target, { force: true });
      },
    });
    await store.apply(prepare());
    await store.apply(act());                              // consumed
    await store.apply(prepare(B));                         // pending
    await store.apply({ ...human(), sessionId: NEXT });    // human turn
    const third = 'a0000000-0000-4000-8000-000000000003';
    await store.apply({ ...cancel(), sessionId: NEXT });   // cancelled tombstone
    await store.apply({ operation: 'retire', sessionId: NEXT, movedTo: third });
    expect(await read()).toContain(row());
    onOverflow = true;
    const replied = vi.fn();
    const wait = store.apply({ ...prepare(), sessionId: third }).then(replied);
    try {
      const beforeUnlink = await Promise.race([entered.promise.then(() => true), wait.then(() => false)]);
      expect(beforeUnlink).toBe(true);
      expect(replied).not.toHaveBeenCalled();
    } finally {
      unblock.open();
    }
    await wait;
    expect(replied).toHaveBeenCalledWith(expect.objectContaining({ ok: false, applied: false, state: 'loud' }));
    await loud();
    expect(await store.apply(act())).toMatchObject({ ok: false, applied: false });
    expect(await store.apply(prepare())).toMatchObject({ ok: false, applied: false });
  });

  it.each([
    ['human', human('turn-b')],
    ['cancel', cancel(B)],
    ['retire', request('retire', { movedTo: NEXT })],
  ])('fails loud if %s needs a metadata slot when the budget is full', async (_op, operation) => {
    const store = await start({ maxMetadata: 1 });
    await store.apply(prepare());
    expect(await store.apply(act())).toMatchObject({ applied: true });
    expect(await store.apply(operation)).toMatchObject({ ok: false, applied: false, state: 'loud' });
    await loud();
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

  it('validates the latest window mapping immediately before starting the atomic write', async () => {
    let changedBeforeWrite = false, reads = 0;
    const store = await start({
      resolveTitles: () => {
        if (++reads === 2) queueMicrotask(() => { titles.clear(); changedBeforeWrite = true; });
        return titles;
      },
      write: (target, text) => {
        if (changedBeforeWrite) throw new Error('stale mapping');
        return fs.writeFile(target, text);
      },
    });
    await store.apply(prepare());
    expect(await store.apply(act())).toMatchObject({ applied: true });
  });

  it('removes the real publication and owner directory on graceful stop', async () => {
    const store = await start();
    await store.apply(prepare());
    expect(await store.apply(act())).toMatchObject({ applied: true });
    expect(await read()).toContain(row());
    expect((await fs.stat(file + '.lock')).isDirectory()).toBe(true);
    await store.stop();
    await loud();
    await expect(fs.stat(file + '.lock')).rejects.toMatchObject({ code: 'ENOENT' });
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
    await expect(fs.stat(file + '.lock')).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await store.apply(prepare(B))).toMatchObject({ applied: false });
  });

  it('does not start a write after a stop requested during row validation', async () => {
    let stopping;
    const write = vi.fn((target, text) => fs.writeFile(target, text));
    const store = await start({
      write,
      resolveTitles: () => {
        stopping = store.stop();
        return titles;
      },
    });
    await store.apply(prepare());
    expect(await store.apply(act())).toMatchObject({ applied: false });
    await stopping;
    expect(write).not.toHaveBeenCalled();
    await loud();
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
    expect(await read()).toBe(`# wezterm-bell-mail 2 ${START}\n` + row(START + 300_000));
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

  it.each(['missing', 'malformed'])('leaves a lock with a %s owner and its publication alone', async (kind) => {
    await fs.mkdir(file + '.lock');
    if (kind === 'malformed') await fs.writeFile(path.join(file + '.lock', 'owner.json'), '{');
    await fs.writeFile(file, 'existing publication');
    const store = await start();
    expect(await store.apply(prepare())).toMatchObject({ applied: false });
    await store.stop();
    expect(await read()).toBe('existing publication');
  });

  it('can start after another process dies with only an unpublished staged record', async () => {
    const worker = runWorker(`
      import fs from 'node:fs/promises';
      const token = 'a0000000-0000-4000-8000-000000000013';
      const staged = process.argv[1] + '.lock.stage-' + token;
      await fs.mkdir(staged);
      await fs.writeFile(staged + '/owner.json', JSON.stringify({ pid: process.pid, token }));
      console.log('staged');
      setInterval(() => {}, 1000);
    `, file);
    try {
      expect(await worker.line()).toBe('staged');
    } finally {
      await worker.kill();
    }
    await expect(fs.stat(file + '.lock')).rejects.toMatchObject({ code: 'ENOENT' });
    const store = await start();
    expect(await store.apply(prepare())).toMatchObject({ applied: true });
  });

  it('can reclaim a stale lock even when the previous reclaiming process also died', async () => {
    const deadPid = spawnSync(process.execPath, ['-e', '']).pid;
    const owner = { pid: deadPid, token: 'a0000000-0000-4000-8000-000000000011' };
    const abandoned = { pid: deadPid, token: 'a0000000-0000-4000-8000-000000000012' };
    const lock = file + '.lock';
    const claim = path.join(lock, 'reclaim-' + owner.token);
    await fs.mkdir(claim, { recursive: true });
    await fs.writeFile(path.join(lock, 'owner.json'), JSON.stringify(owner));
    await fs.writeFile(path.join(claim, 'owner.json'), JSON.stringify(abandoned));
    await fs.writeFile(file, 'paper from an abrupt stop');
    const store = await start();
    expect(await store.apply(prepare())).toMatchObject({ applied: true });
    await loud();
  });

  it('reports a failed stop when ownership has become unverifiable', async () => {
    const store = await start();
    await store.apply(prepare());
    await store.apply(act());
    const published = await read();
    await fs.writeFile(path.join(file + '.lock', 'owner.json'), '{');
    await expect(store.stop()).rejects.toThrow(/владение/);
    expect(await read()).toBe(published);
  });

  it('excludes a different live process and lets just one contender reclaim its dead owner record', async () => {
    const module = new URL('./bell-mail.js', import.meta.url).href;
    const code = `
      import { createBellMailStore } from ${JSON.stringify(module)};
      const store = createBellMailStore({
        file: process.argv[1], listPanes: async () => [{ pane_id: 7, title: 'co-mail' }],
        now: () => ${START},
        resolveTitles: () => new Map([[${JSON.stringify(SID)}, { pid: 42, titleKey: 'co-mail' }]]),
        log: console.error,
      });
      const armed = await store.start();
      if (armed) {
        await store.apply(${JSON.stringify(prepare())});
        if (!(await store.apply(${JSON.stringify(act())})).applied) throw new Error('fixture could not publish');
      }
      console.log(armed ? 'armed' : 'rejected');
      setInterval(() => {}, 1000);
    `;
    const workers = [runWorker(code, file), runWorker(code, file)];
    try {
      expect((await Promise.all(workers.map(worker => worker.line()))).sort()).toEqual(['armed', 'rejected']);
      expect(await read()).toContain(row());
      expect(await (await start()).apply(prepare())).toMatchObject({ applied: false });
    } finally {
      await Promise.all(workers.map(worker => worker.kill()));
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

describe('bell-mail v2', () => {
  it('clears on generation change and ignores stale retire and prepare', async () => {
    const store = await start();
    await store.apply(prepare());
    await store.apply(act());
    await store.apply(prepare(B));
    const next = { ...prepare(NEXT), generation: 2 };
    expect(await store.apply(next)).toMatchObject({ applied: true, generation: 2 });
    await loud();
    expect(await store.apply({ ...prepare(B), generation: 2 })).toMatchObject({ applied: false });
    expect(await store.apply({ ...act(NEXT), generation: 2 })).toMatchObject({ applied: true });
    const retire = request('retire', { generation: 1, movedTo: NEXT });
    expect(await store.apply(retire)).toMatchObject({ applied: false, generation: 1 });
    expect(await store.apply(prepare(LETTER2))).toMatchObject({ applied: false });
    expect(await store.apply({ ...act(), deadlineAt: 1 })).toMatchObject({ reason: 'duplicate', deadlineAt: 1 });
    expect(await read()).toContain(row());
    expect(await store.apply({ ...retire, generation: 2 })).toMatchObject({ applied: true });
    await loud();
    expect(await store.apply({ ...prepare(LETTER2), generation: 2 })).toMatchObject({ applied: false });
    expect(await store.apply({ ...prepare(LETTER2), generation: 3 })).toMatchObject({ applied: true });
  });

  it.each([{ deadlineAt: undefined }, { deadlineAt: START }, { deadlineAt: START + 1001 },
    { generation: 2 }, { protocol: 1 }, { operation: 'activate' }])('clears on invalid ACT %j', async fields => {
    const store = await start();
    await store.apply(prepare());
    await store.apply(act());
    await store.apply(prepare(B));
    expect(await store.apply({ ...act(B), ...fields })).toMatchObject({ applied: false });
    await loud();
    expect(await store.apply(act(B))).toMatchObject({ applied: false });
  });

  it.each(['timeout', 'disconnect'])('guards queued and in-flight ACT on %s', async mode => {
    const entered = gate(), release = gate();
    let disconnected = false;
    const listPanes = vi.fn(async () => {
      entered.open();
      await release.promise;
      return [{ pane_id: 0, title: 'co-mail' }];
    });
    const store = await start({ listPanes });
    await store.apply(prepare());
    await store.apply({ ...prepare(B), sessionId: NEXT });
    const context = { disconnected: () => disconnected };
    const first = store.apply(act(), context);
    await entered.promise;
    const second = store.apply({ ...act(B), sessionId: NEXT }, context);
    if (mode === 'timeout') now += 750;
    else disconnected = true;
    release.open();
    expect((await Promise.all([first, second])).map(r => r.applied)).toEqual([false, false]);
    expect(listPanes).toHaveBeenCalledTimes(1);
    await loud();
  });

  it.each(['failed', 'expired'])('replays a previously %s publication without confirming it or changing a later mute', async kind => {
    let writes = 0;
    const store = await start({ write: async (target, text) => {
      writes++;
      if (writes === 1 && kind === 'failed') throw new Error('cannot publish');
      await fs.writeFile(target, text);
      if (writes === 1) now += 750;
    } });
    await store.apply(prepare());
    expect(await store.apply(act())).toMatchObject({ applied: false });
    await loud();
    await store.apply(prepare(B));
    expect(await store.apply(act(B, LETTER, 'other'))).toMatchObject({ applied: true });
    const published = await read();
    expect(await store.apply(act())).toMatchObject({ applied: false, reason: 'unconfirmed', deadlineAt: now + 750 });
    expect(await store.apply(act(B, LETTER, 'other'))).toMatchObject({ ok: true, applied: false, reason: 'duplicate' });
    expect(writes).toBe(2);
    expect(await read()).toBe(published);
  });

  it('removes a publication when time runs out during rename', async () => {
    const store = await start({ write: async (name, text) => {
      await fs.writeFile(name, text);
      now += 750;
    } });
    await store.apply(prepare());
    expect(await store.apply(act())).toMatchObject({ applied: false });
    await loud();
  });

  it.each([
    { panes: [] },
    { panes: [{ pane_id: 7, title: 'other' }] },
    { panes: [{ pane_id: -1, title: 'co-mail' }] },
    { panes: [{ pane_id: 7, title: 'co-mail' }, { pane_id: 8, title: 'other' }] },
  ])('rejects ambiguous or unmatched panes %j', async ({ panes }) => {
    const store = await start({ listPanes: async () => panes });
    await store.apply(prepare());
    expect(await store.apply(act())).toMatchObject({ applied: false });
    await loud();
  });

  it('preserves human turns and clears even when the client disconnects', async () => {
    const store = await start();
    await store.apply(prepare());
    await store.apply(act());
    expect(await store.apply(human(), { disconnected: () => true })).toMatchObject({ applied: true });
    await loud();
    await store.apply({ ...prepare(B), generation: 2 });
    expect(await store.apply({ ...act(B), generation: 2 })).toMatchObject({ applied: false });
    await loud();
  });

  it('pins pane zero and never rebinds to a different PID on tick', async () => {
    const listPanes = vi.fn(async () => [{ pane_id: 0, title: 'co-mail' }]);
    const store = await start({ listPanes });
    await store.apply(prepare());
    await store.apply(act());
    expect(await read()).toContain('\t42\t0\tco-mail');
    titles.set(SID, match(45, 'co-mail'));
    await store.refresh();
    await loud();
    expect(listPanes).toHaveBeenCalledExactlyOnceWith(42, 750, expect.any(Function));
  });
});

describe('bell-mail publication safeguards', () => {
  it.each(['write error', 'lost mapping'])('treats %s as human without a sender clear', async failure => {
    let fail = true;
    const store = await start({
      listPanes: async () => {
        if (fail && failure === 'lost mapping') titles.delete(SID);
        return [{ pane_id: 7, title: 'co-mail' }];
      },
      write: async (target, text) => {
        if (fail && failure === 'write error') throw new Error('cannot publish');
        await fs.writeFile(target, text);
      },
    });
    await store.apply(prepare());
    await store.apply(prepare(B));
    expect(await store.apply(act())).toMatchObject({ applied: false });
    fail = false;
    titles.set(SID, match(42, 'co-mail'));
    expect(await store.apply(act(B, LETTER, 'other'))).toMatchObject({ applied: false });
    await loud();
    expect(await store.apply(prepare(NEXT))).toMatchObject({ applied: true });
    expect(await store.apply(act(NEXT))).toMatchObject({ applied: false });
    await loud();
  });

  it('keeps an unversioned retirement until the old registration is identified', async () => {
    const store = await start();
    const retire = request('retire', { movedTo: NEXT });
    expect(await store.apply(retire)).toMatchObject({ applied: true });
    for (const generation of [17, 18]) {
      expect(await store.apply({ ...prepare(), generation })).toMatchObject({ applied: false });
    }
    expect(await store.apply({ ...retire, movedTo: LETTER, generation: 16 })).toMatchObject({ applied: false });
    expect(await store.apply({ ...prepare(), generation: 18 })).toMatchObject({ applied: false });
    expect(await store.apply({ ...retire, generation: 18 })).toMatchObject({ applied: true });
    expect(await store.apply({ ...prepare(), generation: 18 })).toMatchObject({ applied: false });
    expect(await store.apply({ ...prepare(), generation: 19 })).toMatchObject({ applied: true });
    expect(await store.apply({ ...act(), generation: 19 })).toMatchObject({ applied: true });
  });

  it.each(['retry', 'changed owner'])('retains ownership on unlink error and rechecks it on %s', async mode => {
    let deny = false;
    const remove = vi.fn(async target => {
      if (deny) throw new Error('busy fixture');
      await fs.rm(target, { force: true });
    });
    const store = await start({ remove });
    await store.apply(prepare());
    await store.apply(act());
    const owner = path.join(file + '.lock', 'owner.json');
    const original = await fs.readFile(owner, 'utf8');
    deny = true;
    const failed = store.stop();
    expect(store.stop()).toBe(failed);
    await expect(failed).rejects.toThrow('busy fixture');
    expect(await fs.readFile(owner, 'utf8')).toBe(original);
    expect(await read()).toContain(row());
    expect(await (await start()).apply(prepare())).toMatchObject({ applied: false });
    deny = false;
    if (mode === 'changed owner') {
      await fs.writeFile(owner, JSON.stringify({ ...JSON.parse(original), token: NEXT }));
      await expect(store.stop()).rejects.toThrow(/владение/);
      expect(await read()).toContain(row());
      await fs.writeFile(owner, original);
    }
    const retry = store.stop();
    expect(store.stop()).toBe(retry);
    await retry;
    expect(remove).toHaveBeenCalledTimes(3); // startup, failed stop, successful retry
    await loud();
    await expect(fs.stat(file + '.lock')).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('passes a live spawn budget through discovery, including disconnect', async () => {
    let gone = false;
    const budgets = [];
    const store = await start({ listPanes: async (_pid, _budget, remaining) => {
      now += 200;
      budgets.push(remaining());
      gone = true;
      budgets.push(remaining());
      return [];
    } });
    await store.apply(prepare());
    await store.apply(act(), { disconnected: () => gone });
    expect(budgets).toEqual([550, 0]);
  });
});

describe('resume cleanup generation', () => {
  const current = request => ({ ...request, generation: 12 });
  const late = { ...human(), generation: 11 };

  it('preserves a newer pending attempt and does not mark its turn human', async () => {
    const store = await start();
    await store.apply(current(prepare()));
    expect(await store.apply(late)).toMatchObject({
      ...late, ok: true, applied: true, reason: 'superseded', state: 'loud',
    });
    expect(await store.apply(current(act()))).toMatchObject({ applied: true });
    expect(await read()).toContain(row());
  });

  it('echoes a repeated resume clear through the command without removing newer active mail', async () => {
    const run = bellMailCommands({ store: await start() })['claude-bell-mail'];
    expect(await run(late)).toMatchObject({ ...late, ok: true, applied: true, state: 'loud' });
    await run(current(prepare()));
    expect(await run(current(act(A, LETTER, 'new-turn')))).toMatchObject({ applied: true });
    const published = await read();
    expect(await run(late)).toMatchObject({
      ...late, ok: true, applied: true, reason: 'superseded', state: 'active',
    });
    expect(await read()).toBe(published);
    const ordinary = await run(human());
    expect(ordinary).toMatchObject({ ok: true, applied: true, state: 'loud' });
    expect(ordinary).not.toHaveProperty('generation');
    await loud();
  });

  it.each([12, 13, 0, -1, 1.5, '11', null, Number.MAX_SAFE_INTEGER + 1])(
    'clears active and pending and echoes non-superseded generation %j', async generation => {
      const run = bellMailCommands({ store: await start() })['claude-bell-mail'];
      await run(current(prepare()));
      expect(await run(current(act()))).toMatchObject({ applied: true });
      await run(current(prepare(B)));
      const clear = { ...human(), generation };
      expect(await run(clear)).toMatchObject({ ...clear, ok: true, applied: true, state: 'loud' });
      await loud();
      expect(await run(current(act(B, LETTER, 'other')))).toMatchObject({ applied: false });
    });

  it('treats a generation from an unknown registration as human, without advancing the registration', async () => {
    const store = await start();
    expect(await store.apply(late)).toMatchObject({ ...late, applied: true, state: 'loud' });
    expect(await store.apply(prepare())).toMatchObject({ applied: true });
    expect(await store.apply(act())).toMatchObject({ applied: false });
    await loud();
  });
});

describe('generation cleanup durability', () => {
  it('withholds superseded until retry removes the old disk row', async () => {
    let busy = false;
    const store = await start({ remove: async target => {
      if (busy) throw new Error('fixture busy');
      await fs.rm(target, { force: true });
    } });
    await store.apply(prepare());
    expect(await store.apply(act())).toMatchObject({ applied: true });
    const newer = { ...prepare(B), generation: 2 };
    const fallback = { ...human(), generation: 1 };
    busy = true;
    expect(await store.apply(newer)).toMatchObject({ ok: false, applied: false });
    for (let i = 0; i < 2; i++) {
      expect(await store.apply(fallback)).toMatchObject({ ...fallback, ok: false, applied: false });
      expect(await read()).toContain(row());
    }
    busy = false;
    expect(await store.apply(fallback)).toMatchObject({ ...fallback, ok: true, applied: true, reason: 'superseded' });
    await loud();
    expect(await store.apply(newer)).toMatchObject({ applied: true });
    expect(await store.apply({ ...act(B), generation: 2 })).toMatchObject({ applied: true });
    expect(await store.apply(fallback)).toMatchObject({ state: 'active', reason: 'superseded' });
    expect(await read()).toContain(row());
  });

  it.each(['expiry', 'retire', 'human', 'cancel'])('makes a matching late ACT replay harmless after %s', async cause => {
    const store = await start();
    await store.apply(prepare());
    if (cause === 'expiry') {
      now += 1_800_000;
      await store.refresh();
    }
    if (cause === 'retire') await store.apply(request('retire', { generation: 1, movedTo: NEXT }));
    if (cause === 'human') await store.apply(human('reset'));
    if (cause === 'cancel') await store.apply(cancel());
    const current = req => ({ ...req, generation: cause === 'retire' ? 2 : 1 });
    await store.apply(current(prepare(LETTER2)));
    expect(await store.apply(act())).toMatchObject({ applied: false, reason: 'unconfirmed' });
    expect(await store.apply(current(prepare(LETTER2)))).toMatchObject({ applied: false });
    await store.apply(current(prepare(B)));
    expect(await store.apply(current(act(B, LETTER, 'new-turn')))).toMatchObject({ applied: true });
    await store.apply(current(prepare(NEXT)));
    const published = await read();
    now += 100;
    expect(await store.apply(act())).toMatchObject({ applied: false, reason: 'unconfirmed', state: 'active' });
    expect(await read()).toBe(published);
    expect(await store.apply(current(act(NEXT, LETTER, 'later-turn')))).toMatchObject({ applied: true });
  });
});

describe('release and human replay safeguards', () => {
  it('consumes a matching ACT for a turn marked human before prepare', async () => {
    const store = await start();
    await store.apply(human());
    await store.apply(prepare());
    expect(await store.apply(act())).toMatchObject({ applied: false, reason: 'unconfirmed' });
    await store.apply(prepare(B));
    expect(await store.apply(act(B, LETTER, 'another'))).toMatchObject({ applied: true });
    await store.apply(prepare(NEXT));
    const published = await read();
    now += 5;
    expect(await store.apply(act())).toMatchObject({ applied: false, reason: 'unconfirmed', state: 'active' });
    expect(await read()).toBe(published);
    expect(await store.apply(act(NEXT, LETTER, 'next'))).toMatchObject({ applied: true });
  });

  function releaseCommand(store) {
    const release = vi.fn(() => 1);
    const run = taskbarHideCommands({
      service: { startedAt: START, release }, bellMail: store, log: vi.fn(),
    })['claude-taskbar-release'];
    return { release, send: () => run({ startedAt: START }) };
  }

  it.each(['owner', 'lock only', 'file only'])('refuses explicit release by a non-owner with %s', async mode => {
    const first = await start();
    if (mode === 'owner') {
      await first.apply(prepare());
      await first.apply(act());
    }
    const other = await start();
    const { release, send } = releaseCommand(other);
    if (mode === 'file only') {
      await first.stop();
      await fs.writeFile(file, 'stale');
    }
    const lock = path.join(file + '.lock', 'owner.json');
    const owner = mode === 'file only' ? null : await fs.readFile(lock, 'utf8');
    expect(await send()).toMatchObject({ ok: false, httpStatus: 500 });
    expect(release).toHaveBeenCalledOnce();
    if (owner) expect(await fs.readFile(lock, 'utf8')).toBe(owner);
    if (mode === 'owner') expect(await read()).toContain(row());
    if (mode === 'file only') {
      expect(await read()).toBe('stale');
      await fs.unlink(file);
    }
    await first.stop();
    expect(await send()).toMatchObject({ ok: true });
  });

  it('retries removal of just the renamed directory after a successor acquires the lock', async () => {
    const removeReleased = vi.fn(async target => {
      if (removeReleased.mock.calls.length === 1) throw new Error('directory busy');
      await fs.rm(target, { recursive: true, force: true });
    });
    const first = await start({ removeReleased });
    const lock = path.join(file + '.lock', 'owner.json');
    const original = JSON.parse(await fs.readFile(lock, 'utf8'));
    const renamed = file + '.lock.released-' + original.token;
    await expect(first.stop()).rejects.toThrow('directory busy');
    expect((await fs.stat(renamed)).isDirectory()).toBe(true);
    const second = await start();
    await second.apply(prepare());
    expect(await second.apply(act())).toMatchObject({ applied: true });
    const successor = await fs.readFile(lock, 'utf8');
    const retry = first.stop();
    expect(first.stop()).toBe(retry);
    await retry;
    expect(removeReleased.mock.calls).toEqual([[renamed], [renamed]]);
    await expect(fs.stat(renamed)).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await fs.readFile(lock, 'utf8')).toBe(successor);
    expect(await read()).toContain(row());
    expect(await releaseCommand(first).send()).toMatchObject({ ok: false, httpStatus: 500 });
  });
});
