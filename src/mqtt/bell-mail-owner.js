import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { isSessionUuid } from '../claude-wt/session-name-helpers.js';

async function readOwner(lock) {
  try {
    if (!(await fs.lstat(lock)).isDirectory()) return null;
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

async function exists(target) {
  try {
    await fs.lstat(target);
    return true;
  } catch (error) {
    if (error.code === 'ENOENT') return false;
    throw error;
  }
}

/** Exclusive local profile ownership, independent of the HTTP port. */
function createBellMailOwner(file, { removeReleased = target => fs.rm(target, { recursive: true, force: true }) } = {}) {
  const lock = file + '.lock';
  const owner = { pid: process.pid, token: randomUUID() };
  const owns = async () => sameOwner(await readOwner(lock), owner);

  async function installOwnerDirectory(target) {
    if (await exists(target)) return false;
    const stage = lock + '.stage-' + owner.token;
    await fs.mkdir(stage, { mode: 0o700 });
    try {
      await fs.writeFile(path.join(stage, 'owner.json'), JSON.stringify(owner), { mode: 0o600, flag: 'wx' });
      // Publish only complete directories. On Windows, libuv's MoveFileExW
      // refuses an existing directory even with MOVEFILE_REPLACE_EXISTING.
      // On POSIX, cooperating writers always publish nonempty directories.
      if (await exists(target)) return false;
      try {
        await fs.rename(stage, target);
      } catch (error) {
        if (error.code === 'ENOENT' || await exists(target)) return false;
        throw error;
      }
      return true;
    } finally {
      await fs.rm(stage, { recursive: true, force: true });
    }
  }

  async function removeClaim(claim) {
    if (sameOwner(await readOwner(claim), owner)) await fs.rm(claim, { recursive: true, force: true });
  }

  async function reclaim() {
    const stale = await readOwner(lock);
    let previous = stale;
    for (let depth = 0; depth < 16 && previous; depth++) {
      if (!definitelyDead(previous.pid)) return false;
      // A claim by a dead process is itself reclaimable. Every successor
      // publishes to a fresh name tied to its predecessor's immutable token.
      const claim = path.join(lock, 'reclaim-' + previous.token);
      if (!await installOwnerDirectory(claim)) {
        previous = await readOwner(claim);
        continue;
      }
      if (!sameOwner(await readOwner(lock), stale)) {
        await removeClaim(claim);
        return false;
      }
      const reaped = lock + '.reaped-' + owner.token;
      try {
        await fs.rename(lock, reaped);
      } catch (error) {
        await removeClaim(claim);
        throw error;
      }
      await fs.rm(reaped, { recursive: true, force: true });
      return true;
    }
    return false;
  }

  async function acquire() {
    if (await installOwnerDirectory(lock)) return true;
    return await reclaim() && await installOwnerDirectory(lock);
  }

  let released = null;
  async function release() {
    // A failed removal after the rename retries only this directory: the lock may already be a successor's.
    if (!released) {
      if (!await owns()) throw new Error('потеряно владение списком при освобождении');
      const target = lock + '.released-' + owner.token;
      await fs.rename(lock, target);
      released = target;
    }
    await removeReleased(released);
    released = null;
  }

  return { acquire, owns, release, releasing: () => released !== null };
}

export { createBellMailOwner, exists };
