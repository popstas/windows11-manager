import fs from 'node:fs/promises';
import path from 'node:path';
import { createWezterm } from '../claude-wt/wezterm-cli.js';
import { bellTitleKey } from '../claude-wt/bell-children-helpers.js';
import { renameWithRetryAsync } from '../rename-retry.js';
import { createBellMailOwner } from './bell-mail-owner.js';

const BELL_MAIL_FILE = '.wezterm-bell-mail';
const PENDING_MS = 1_800_000;
const ACTIVE_MS = 300_000;
const MAX_METADATA = 50_000;

function response(request, state, applied, reason, ok = true) {
  const { operation, sessionId, letterId, attemptId, turnId, movedTo } = request;
  return {
    ok, operation, sessionId, letterId, attemptId, turnId, movedTo, state, applied,
    ...('generation' in request && { generation: request.generation }),
    ...('protocol' in request && { protocol: request.protocol }),
    ...('deadlineAt' in request && { deadlineAt: request.deadlineAt }),
    ...(reason ? { reason } : {}),
  };
}

function validMapping(mapping) {
  return Number.isSafeInteger(mapping?.pid) && mapping.pid > 0
    && typeof mapping.titleKey === 'string' && mapping.titleKey.length > 0
    && !/\p{Cc}/u.test(mapping.titleKey);
}

// The owner serializes writes. Keep the event loop free during flush and rename.
async function writeMailFile(file, text, beforeRename) {
  const tmp = file + '.tmp-' + process.pid;
  try {
    await fs.writeFile(tmp, text, { flush: true, mode: 0o600 });
    await renameWithRetryAsync(tmp, file, beforeRename);
  } catch (error) {
    await fs.rm(tmp, { force: true });
    throw error;
  }
}

async function listWeztermPanes(pid, timeoutMs, remaining) {
  const result = await createWezterm({ timeoutMs }).list(pid, remaining);
  return result.ok ? JSON.parse(result.out) : [];
}

/** One serialized state machine and one writer, armed only after HTTP listens. */
function createBellMailStore({
  file, now = Date.now, write = writeMailFile, remove = target => fs.rm(target, { force: true }),
  resolveTitles, listPanes = listWeztermPanes, log, maxMetadata = MAX_METADATA, removeReleased,
}) {
  const ownership = createBellMailOwner(file, { removeReleased });
  const sessions = new Map();
  const active = new Map();
  let tail = Promise.resolve();
  let armed = false;
  let acquired = false;
  let stopping = false;
  let startup;
  let shutdown;
  let publishedRows = '';
  let lastError = '';
  let metadataCount = 0;
  let capped = false;

  function enqueue(op) {
    const result = tail.then(op);
    tail = result.catch(() => {});
    return result;
  }

  function report(error) {
    const message = error.message;
    if (message !== lastError) log(`bell-mail: ${message}`, 'error');
    lastError = message;
  }

  function start() {
    startup ??= enqueue(async () => {
      if (stopping) return false;
      try {
        acquired = await ownership.acquire();
        if (!acquired) {
          log('bell-mail: локальный список уже занят или владелец неизвестен', 'warn');
          return false;
        }
        if (!await ownership.owns()) return false;
        await remove(file);
        armed = !stopping;
        return armed;
      } catch (error) {
        report(error);
        return false;
      }
    });
    return startup;
  }

  function session(sessionId) {
    if (!sessions.has(sessionId)) {
      sessions.set(sessionId, { generation: 0, pending: new Map(), used: new Map(), humanTurns: new Set(), movedTo: null });
    }
    return sessions.get(sessionId);
  }

  function pendingAt(record, attemptId, at) {
    const pending = record.pending.get(attemptId);
    if (pending && pending.expires <= at) {
      record.pending.delete(attemptId);
      record.used.set(attemptId, pending);
      return undefined;
    }
    return pending;
  }

  function retirePending(record) {
    for (const [id, pending] of record.pending) record.used.set(id, pending);
    record.pending.clear();
  }

  async function publish(at, activation) {
    try {
      if (!active.size && publishedRows === '') return true;
      if (!await ownership.owns()) throw new Error('потеряно владение списком');
      if (stopping || (activation && !activation.live())) return false;
      // Проверка владельца ждёт диск. К тому времени тик мог заменить
      // снимок окон, поэтому привязку берём только после проверки.
      const titles = active.size ? resolveTitles([...active.keys()]) : new Map();
      const rows = [];
      for (const [id, current] of active) {
        const mapping = titles.get(id);
        if (current.expires <= at || !validMapping(mapping) || mapping.pid !== current.pid
            || (activation?.id === id && mapping.titleKey !== activation.titleKey)) {
          active.delete(id);
          continue;
        }
        rows.push(`${current.expires}\t${id}\t${current.pid}\t${current.paneId}\t${mapping.titleKey}\n`);
      }
      const body = rows.join('');
      if (body !== publishedRows || (activation && body)) {
        if (stopping) return false;
        if (body) await write(file, `# wezterm-bell-mail 2 ${at}\n` + body, () => {
          if (stopping || (activation && !activation.live())) throw new Error('activation expired');
          if (activation) {
            const latest = resolveTitles([activation.id]).get(activation.id);
            if (latest?.pid !== activation.pid || latest.titleKey !== activation.titleKey) {
              throw new Error('activation window changed');
            }
          }
        });
        else await remove(file);
        publishedRows = body;
      }
      lastError = '';
      return true;
    } catch (error) {
      publishedRows = null;
      try {
        if (await ownership.owns()) {
          await remove(file);
          publishedRows = '';
        }
      } catch (cleanup) {
        report(new Error(`${error.message}; не удалось удалить список: ${cleanup.message}`));
        return false;
      }
      report(error);
      return false;
    }
  }

  function stateOf(sessionId, at) {
    return active.get(sessionId)?.expires > at ? 'active' : 'loud';
  }

  function reserveMetadata() {
    if (metadataCount >= maxMetadata) return false;
    metadataCount++;
    return true;
  }

  async function disableAtCapacity(request, at) {
    capped = true;
    sessions.clear();
    active.clear();
    log(`bell-mail: лимит метаданных (${maxMetadata}), приглушение отключено до перезапуска`, 'warn');
    await publish(at);
    return response(request, 'loud', false, 'metadata capacity', false);
  }

  async function bindPane(sessionId, remaining, live) {
    const mapping = resolveTitles([sessionId]).get(sessionId);
    if (!validMapping(mapping) || !live()) return null;
    const { pid, titleKey } = mapping;
    try {
      const budget = remaining();
      if (budget <= 0 || budget > 1000) return null;
      const panes = await listPanes(pid, budget, () => live() ? remaining() : 0);
      if (!live() || !Array.isArray(panes) || panes.length !== 1) return null;
      const paneId = panes[0]?.pane_id;
      if (!Number.isSafeInteger(paneId) || paneId < 0 || bellTitleKey(panes[0].title) !== titleKey) return null;
      return { pid, titleKey, paneId };
    } catch (error) {
      report(error);
      return null;
    }
  }

  function apply(request, { disconnected = () => false } = {}) {
    const { deadlineAt, generation, protocol } = request;
    const validGeneration = Number.isSafeInteger(generation) && generation > 0;
    const remaining = () => deadlineAt - now();
    const live = () => !stopping && !disconnected() && Number.isSafeInteger(deadlineAt)
      && remaining() <= 1000 && remaining() > 0;
    const eligible = request.operation === 'activateV2' && protocol === 2 && validGeneration && live();
    return enqueue(async () => {
      const { operation, promptHash, turnId } = request;
      const sessionId = request.sessionId.toLowerCase();
      const letterId = request.letterId?.toLowerCase();
      const attemptId = request.attemptId?.toLowerCase();
      if (capped) return response(request, 'loud', false, 'metadata capacity', false);
      const onTime = eligible && live();
      const available = !stopping && armed && await ownership.owns();
      if (!available || stopping) {
        return response(request, 'loud', false, 'bell-mail unavailable', false);
      }
      const at = now();
      const record = session(sessionId);
      // Resume and uncertain ACT cleanup can carry a generation. Ordinary human always clears.
      if (operation === 'human' && validGeneration && Number.isSafeInteger(record.generation)
          && record.generation > generation) {
        // Generation may already have advanced when removing the old row failed.
        if (publishedRows === null && !await publish(at)) {
          return response(request, 'loud', false, 'publication failed', false);
        }
        return response(request, stateOf(sessionId, now()), true, 'superseded');
      }
      if (operation === 'prepare' || (operation === 'retire' && generation !== undefined)) {
        if (!validGeneration || (operation === 'prepare' && protocol !== 2) || generation < record.generation) {
          return response(request, stateOf(sessionId, at), false, 'invalid protocol or generation');
        }
        // A legacy retirement can arrive before any versioned registration.
        // Only the matching retire can establish which generation it retired.
        if (record.movedTo && !record.generation) {
          if (operation === 'prepare') return response(request, 'loud', false, 'retired session');
          if (record.movedTo !== request.movedTo.toLowerCase()) return response(request, 'loud', false, 'retire conflict', false);
          record.generation = generation;
        }
        if (generation > record.generation) {
          if (record.movedTo) metadataCount--;
          record.movedTo = null;
          record.generation = generation;
          retirePending(record);
          if (active.delete(sessionId) && operation === 'prepare' && !await publish(at)) {
            return response(request, 'loud', false, 'publication failed', false);
          }
        }
        // Retry failed cleanup before acknowledging even a repeated prepare.
        if (operation === 'prepare' && publishedRows === null && !await publish(at)) {
          return response(request, 'loud', false, 'publication failed', false);
        }
      }
      const pending = pendingAt(record, attemptId, at);
      const fingerprint = record.used.get(attemptId);

      if (operation === 'retire') {
        const movedTo = request.movedTo.toLowerCase();
        if (record.movedTo && record.movedTo !== movedTo) {
          return response(request, 'loud', false, 'retire conflict', false);
        }
        if (!record.movedTo && !reserveMetadata()) return disableAtCapacity(request, at);
        record.movedTo = movedTo;
        retirePending(record);
        active.delete(sessionId);
        const ok = await publish(at);
        return response(request, 'loud', ok, ok ? undefined : 'publication failed', ok);
      }
      if (record.movedTo && operation === 'prepare') return response(request, 'loud', false, 'retired session');

      if (operation === 'prepare') {
        if (record.used.has(attemptId) || (pending && (pending.letterId !== letterId || pending.promptHash !== promptHash))) {
          return response(request, stateOf(sessionId, at), false, 'attempt unavailable');
        }
        if (!pending) {
          if (!reserveMetadata()) return disableAtCapacity(request, at);
          record.pending.set(attemptId, { generation, letterId, promptHash, expires: at + PENDING_MS });
        }
        return response(request, 'pending', true);
      }

      if (operation === 'cancel') {
        const cancelled = !record.used.has(attemptId) && (!pending || pending.letterId === letterId);
        if (cancelled) {
          if (!pending && !reserveMetadata()) return disableAtCapacity(request, at);
          record.pending.delete(attemptId);
          record.used.set(attemptId, pending ?? null);
        }
        return response(request, stateOf(sessionId, at), cancelled);
      }

      // An exact replay never enters the human fallback, even after its
      // activation expired, was cleared, or another letter became active.
      if (operation === 'activateV2' && protocol === 2 && fingerprint && fingerprint.generation === generation
          && fingerprint.letterId === letterId && fingerprint.promptHash === promptHash) {
        if (fingerprint.turnId === turnId) {
          return response(request, stateOf(sessionId, at), false, fingerprint.published ? 'duplicate' : 'unconfirmed');
        }
        // An expired or retired preparation has no turn yet. Clear once on its
        // first matching ACT, then recognize retries even after a new generation.
        fingerprint.turnId ??= turnId;
      }

      let publicationFailed = false;
      if (operation === 'activateV2' && protocol === 2 && !record.movedTo && generation === record.generation
          && pending && pending.letterId === letterId && pending.promptHash === promptHash) {
        // Consume once, but only a committed, on-time publication can be acknowledged on replay.
        // A turn already marked human still records its turn, so a replay cannot clear a newer mute.
        const attempt = { letterId, turnId, promptHash, generation, published: false };
        record.pending.delete(attemptId);
        record.used.set(attemptId, attempt);
        const binding = !record.humanTurns.has(turnId) && onTime && live() && await bindPane(sessionId, remaining, live);
        if (binding && live() && pending.expires > now()) {
          active.set(sessionId, { pid: binding.pid, paneId: binding.paneId, expires: at + ACTIVE_MS });
          const ok = await publish(at, { id: sessionId, ...binding, live });
          if (ok && live() && stateOf(sessionId, now()) === 'active') {
            attempt.published = true;
            return response(request, 'active', true);
          }
          publicationFailed = !ok;
          // A rename already in progress cannot be recalled. Clear before returning.
        }
      }

      // Unconfirmed activation and explicit human both clear all prior mail.
      if (!record.humanTurns.has(turnId) && !reserveMetadata()) return disableAtCapacity(request, at);
      record.humanTurns.add(turnId);
      retirePending(record);
      active.delete(sessionId);
      const ok = await publish(at);
      if (publicationFailed) return response(request, 'loud', false, 'publication failed', false);
      if (operation !== 'human') return response(request, 'loud', false, 'unconfirmed', ok);
      return response(request, 'loud', ok, ok ? undefined : 'publication failed', ok);
    });
  }

  function refresh() {
    return enqueue(async () => {
      if (stopping || !armed) return;
      const at = now();
      for (const record of sessions.values()) {
        for (const attemptId of record.pending.keys()) pendingAt(record, attemptId, at);
      }
      if (active.size || publishedRows !== '') await publish(at);
    });
  }

  // Explicit release confirms only when no list or lock of any instance remains.
  async function confirmReleased() {
    for (const target of [file, file + '.lock']) {
      try {
        await fs.lstat(target);
      } catch (error) {
        if (error.code === 'ENOENT') continue;
        throw error;
      }
      throw new Error(`${path.basename(target)} другого владельца на месте, очистка не подтверждена`);
    }
  }

  function stop({ explicit = false } = {}) {
    stopping = true;
    armed = false;
    shutdown ??= enqueue(async () => {
      active.clear();
      sessions.clear();
      if (!acquired) return;
      // After the lock rename only the renamed directory is left to remove.
      if (!ownership.releasing()) {
        if (!await ownership.owns()) throw new Error('потеряно владение списком при остановке');
        await remove(file);
      }
      await ownership.release();
      acquired = false;
    }).catch(error => {
      // A later release retries under the same owner, with the writer still disabled.
      shutdown = undefined;
      throw error;
    });
    return explicit ? shutdown.then(confirmReleased) : shutdown;
  }

  return { start, apply, refresh, stop };
}

export { BELL_MAIL_FILE, createBellMailStore };
