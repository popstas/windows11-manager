import fs from 'node:fs/promises';
import { writeFileAtomic } from '../commands/write-file-atomic.js';
import { createBellMailOwner } from './bell-mail-owner.js';

const BELL_MAIL_FILE = '.wezterm-bell-mail';
const PENDING_MS = 1_800_000;
const ACTIVE_MS = 300_000;
const MAX_METADATA = 50_000;

function response(request, state, applied, reason, ok = true) {
  const { operation, sessionId, letterId, attemptId, turnId, movedTo } = request;
  return {
    ok, operation, sessionId, letterId, attemptId, turnId, movedTo, state, applied,
    ...(reason ? { reason } : {}),
  };
}

function validMapping(mapping) {
  return Number.isSafeInteger(mapping?.pid) && mapping.pid > 0
    && typeof mapping.titleKey === 'string' && mapping.titleKey.length > 0
    && !/\p{Cc}/u.test(mapping.titleKey);
}

/** One serialized state machine and one writer, armed only after HTTP listens. */
function createBellMailStore({
  file, now = Date.now, write = writeFileAtomic, remove = target => fs.rm(target, { force: true }),
  resolveTitles, log, maxMetadata = MAX_METADATA,
}) {
  const ownership = createBellMailOwner(file);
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
      sessions.set(sessionId, { pending: new Map(), used: new Map(), humanTurns: new Set(), movedTo: null });
    }
    return sessions.get(sessionId);
  }

  function pendingAt(record, attemptId, at) {
    const pending = record.pending.get(attemptId);
    if (pending && pending.expires <= at) {
      record.pending.delete(attemptId);
      record.used.set(attemptId, null);
      return undefined;
    }
    return pending;
  }

  function retirePending(record) {
    for (const attemptId of record.pending.keys()) record.used.set(attemptId, null);
    record.pending.clear();
  }

  async function publish(at, forceWrite = false) {
    try {
      if (!active.size && publishedRows === '') return true;
      if (!await ownership.owns()) throw new Error('потеряно владение списком');
      if (stopping) return false;
      // Проверка владельца ждёт диск. К тому времени тик мог заменить
      // снимок окон, поэтому привязку берём только после проверки.
      const titles = active.size ? resolveTitles([...active.keys()]) : new Map();
      const rows = [];
      for (const [id, current] of active) {
        const mapping = titles.get(id);
        if (current.expires <= at || !validMapping(mapping)) {
          active.delete(id);
          continue;
        }
        rows.push(`${current.expires}\t${id}\t${mapping.pid}\t${mapping.titleKey}\n`);
      }
      const body = rows.join('');
      if (body !== publishedRows || (forceWrite && body)) {
        if (stopping) return false;
        if (body) await write(file, `# wezterm-bell-mail 1 ${at}\n` + body);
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

  function apply(request) {
    return enqueue(async () => {
      const { operation, promptHash, turnId } = request;
      const sessionId = request.sessionId.toLowerCase();
      const letterId = request.letterId?.toLowerCase();
      const attemptId = request.attemptId?.toLowerCase();
      if (capped) return response(request, 'loud', false, 'metadata capacity', false);
      const available = !stopping && armed && await ownership.owns();
      if (!available || stopping) {
        return response(request, 'loud', false, 'bell-mail unavailable', false);
      }
      const at = now();
      const record = session(sessionId);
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
      if (record.movedTo && operation !== 'activate') return response(request, 'loud', false, 'retired session');

      if (operation === 'prepare') {
        if (record.used.has(attemptId) || (pending && (pending.letterId !== letterId || pending.promptHash !== promptHash))) {
          return response(request, stateOf(sessionId, at), false, 'attempt unavailable');
        }
        if (!pending) {
          if (!reserveMetadata()) return disableAtCapacity(request, at);
          record.pending.set(attemptId, { letterId, promptHash, expires: at + PENDING_MS });
        }
        return response(request, 'pending', true);
      }

      if (operation === 'cancel') {
        const cancelled = !record.used.has(attemptId) && (!pending || pending.letterId === letterId);
        if (cancelled) {
          if (!pending && !reserveMetadata()) return disableAtCapacity(request, at);
          record.pending.delete(attemptId);
          record.used.set(attemptId, null);
        }
        return response(request, stateOf(sessionId, at), cancelled);
      }

      // An exact replay never enters the human fallback, even after its
      // activation expired, was cleared, or another letter became active.
      if (operation === 'activate' && fingerprint && fingerprint.letterId === letterId
          && fingerprint.turnId === turnId && fingerprint.promptHash === promptHash) {
        return response(request, stateOf(sessionId, at), false, 'duplicate');
      }

      if (operation === 'activate' && !record.movedTo && pending && pending.letterId === letterId
          && pending.promptHash === promptHash && !record.humanTurns.has(turnId)) {
        record.pending.delete(attemptId);
        record.used.set(attemptId, { letterId, turnId, promptHash });
        active.set(sessionId, { letterId, attemptId, expires: at + ACTIVE_MS });
        const ok = await publish(at, true);
        if (!ok) active.delete(sessionId);
        const applied = ok && !stopping && stateOf(sessionId, now()) === 'active';
        return response(request, applied ? 'active' : 'loud', applied,
          applied ? undefined : (ok ? 'window unavailable' : 'publication failed'), ok);
      }

      // Unconfirmed activation and explicit human both clear all prior mail.
      if (!record.humanTurns.has(turnId) && !reserveMetadata()) return disableAtCapacity(request, at);
      record.humanTurns.add(turnId);
      retirePending(record);
      active.delete(sessionId);
      const ok = await publish(at);
      if (operation === 'activate') return response(request, 'loud', false, 'unconfirmed', ok);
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

  function stop() {
    stopping = true;
    armed = false;
    shutdown ??= enqueue(async () => {
      active.clear();
      sessions.clear();
      if (!acquired) return;
      if (!await ownership.owns()) throw new Error('потеряно владение списком при остановке');
      try {
        await remove(file);
      } finally {
        await ownership.release();
      }
    });
    return shutdown;
  }

  return { start, apply, refresh, stop };
}

export { BELL_MAIL_FILE, createBellMailStore };
