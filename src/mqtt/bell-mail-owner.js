import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { isSessionUuid } from '../claude-wt/session-name-helpers.js';

async function readOwner(lock) {
  try {
    const owner = JSON.parse(await fs.readFile(path.join(lock, 'owner.json'), 'utf8'));
    if (Number.isInteger(owner?.pid) && owner.pid > 0 && owner.pid <= 0x7fffffff && isSessionUuid(owner.token)) {
      return owner;
    }
  } catch {
    // An incomplete or unreadable owner record is not evidence of a dead PID.
  }
  return null;
}

function definitelyDead(pid) {
  try {
    process.kill(pid, 0);
  } catch (error) {
    return error.code === 'ESRCH';
  }
  return false;
}

function sameOwner(a, b) {
  return Boolean(a && b && a.pid === b.pid && a.token === b.token);
}

/** Exclusive local profile ownership, independent of the HTTP port. */
function createBellMailOwner(file) {
  const lock = file + '.lock';
  const owner = { pid: process.pid, token: randomUUID() };
  const owns = async () => sameOwner(await readOwner(lock), owner);

  async function reclaim() {
    const stale = await readOwner(lock);
    if (!stale || !definitelyDead(stale.pid)) return false;
    // One claimant per dead owner. Recheck after mkdir: another process may
    // already have reclaimed the path and acquired a new lock in the gap.
    const claim = path.join(lock, 'reclaim-' + stale.token);
    try {
      await fs.mkdir(claim, { mode: 0o700 });
    } catch (error) {
      if (error.code === 'EEXIST' || error.code === 'ENOENT') return false;
      throw error;
    }
    if (!sameOwner(await readOwner(lock), stale)) {
      await fs.rmdir(claim);
      return false;
    }
    const reaped = lock + '.reaped-' + owner.token;
    await fs.rename(lock, reaped);
    await fs.rm(reaped, { recursive: true, force: true });
    return true;
  }

  async function acquire() {
    try {
      await fs.mkdir(lock, { mode: 0o700 });
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      if (!await reclaim()) return false;
      try {
        await fs.mkdir(lock, { mode: 0o700 });
      } catch (collision) {
        if (collision.code === 'EEXIST') return false;
        throw collision;
      }
    }
    try {
      await fs.writeFile(path.join(lock, 'owner.json'), JSON.stringify(owner), { mode: 0o600, flag: 'wx' });
    } catch (error) {
      await fs.rm(lock, { recursive: true, force: true });
      throw error;
    }
    return true;
  }

  async function release() {
    if (!await owns()) return;
    const released = lock + '.released-' + owner.token;
    await fs.rename(lock, released);
    await fs.rm(released, { recursive: true, force: true });
  }

  return { acquire, owns, release };
}

export { createBellMailOwner };
