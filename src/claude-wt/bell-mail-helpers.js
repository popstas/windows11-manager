import { vendorOf } from './vendors.js';
import { bellTitleKey } from './bell-children-helpers.js';
import { isSessionUuid } from './session-name-helpers.js';
import { stripTitleDecoration } from './title-helpers.js';

/** Keep every possible claimant of a title, including ones the picker ranks lower. */
function indexBellMailCandidates(sessions) {
  const candidates = new Map();
  for (const session of sessions) {
    if (typeof session?.id !== 'string' || !session.id || session.kind === 'background') continue;
    // Only a confirmed closed process frees the title; unknown liveness still blocks the mute.
    if (session.live === false) continue;
    const titleKey = bellTitleKey(session.title);
    const key = stripTitleDecoration(titleKey);
    if (!key) continue;
    const ids = candidates.get(key) ?? new Map();
    const uuid = isSessionUuid(session.id);
    const id = uuid ? session.id.toLowerCase() : session.id;
    const titles = ids.get(id) ?? new Set();
    const eligible = vendorOf(session.vendor).bellMail && session.live === true && uuid;
    if (eligible) titles.add(titleKey);
    ids.set(id, titles);
    candidates.set(key, ids);
  }
  return candidates;
}

function mergeBellMailCandidates(dumps, now) {
  const merged = new Map();
  for (const dump of dumps) {
    // An unverified source may contain a namesake even with an empty cache.
    if (!dump.bellMailReadable || dump.bellMailReachable === false
        || !Number.isFinite(dump.mtimeMs) || dump.mtimeMs > now || now - dump.mtimeMs >= 300_000) return new Map();
    for (const [key, candidates] of dump.bellMailCandidates) {
      const ids = merged.get(key) ?? new Map();
      for (const [id, titles] of candidates) {
        const eligible = ids.get(id) ?? new Set();
        for (const title of titles) eligible.add(title);
        ids.set(id, eligible);
      }
      merged.set(key, ids);
    }
  }
  return merged;
}

function resolveBellMailTitles(windows, candidates) {
  const bySession = new Map();
  for (const { title, pid } of windows) {
    const titleKey = bellTitleKey(title);
    const ids = candidates.get(stripTitleDecoration(titleKey));
    if (!ids) continue;
    for (const [id, eligible] of ids) {
      const safe = eligible.has(titleKey) && ids.size === 1 && Number.isSafeInteger(pid) && pid > 0
        && !/\p{Cc}/u.test(title);
      bySession.set(id, safe && !bySession.has(id) ? { pid, titleKey } : null);
    }
  }
  return new Map([...bySession].filter(([, match]) => match));
}

export { indexBellMailCandidates, mergeBellMailCandidates, resolveBellMailTitles };
