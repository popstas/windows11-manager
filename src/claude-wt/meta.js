import path from 'node:path';
import { normalizeMeta } from './meta-helpers.js';
import { fileOps, netReads, runSync } from './net-reads.js';

// Тот же бюджет и та же причина, что у progress.js: каталог на сетевом диске,
// пикер опрашивает раз в секунду, одного mtime мало (SMB отдаёт закэшированные
// атрибуты). Вызывать только из view-слоя, никогда из тика демона.
let cache = new Map();
let cachedDir = '';
const MAX_AGE_MS = 3000;
// Мета почти не меняется, поэтому фон службы берёт её реже состояний. Период
// равен сроку, и фон каждый раз перечитывает файл целиком.
const META_EVERY_MS = 3000;

/** Правила чтения одного файла (`net-reads.js`), как у состояний. */
function* entryRules(hit, file, nowMs, aheadMs = 0) {
  let stat;
  try {
    stat = yield fileOps.stat(file);
  } catch {
    return null;
  }
  if (hit && hit.mtimeMs === stat.mtimeMs && nowMs - hit.readAt < MAX_AGE_MS - aheadMs) return hit;
  let value = null;
  try {
    value = normalizeMeta(JSON.parse(yield fileOps.read(file)));
  } catch {
    value = null;
  }
  return { mtimeMs: stat.mtimeMs, readAt: nowMs, value };
}

/**
 * Метаданные SessionStart для перечисленных сессий.
 *
 * Читаются только файлы известных id — как у progress. Нужен `started` для
 * сортировки oldest/newest в пикере. Хранилище службы и `oneOff` — как у
 * `loadProgress`.
 */
function loadMeta(dir, sessionIds, nowMs = Date.now(), { oneOff = false } = {}) {
  if (!dir || !sessionIds?.length) return {};
  const net = oneOff ? null : netReads();
  if (net) {
    const found = {};
    for (const id of sessionIds) {
      const file = path.join(dir, `${id}.meta.json`);
      const entry = net.get(file, (hit, at, aheadMs) => entryRules(hit, file, at, aheadMs), META_EVERY_MS);
      if (entry?.value) found[id] = entry.value;
    }
    return found;
  }
  if (cachedDir !== dir) {
    cache = new Map();
    cachedDir = dir;
  }
  const out = {};
  const alive = new Set();
  for (const id of sessionIds) {
    const file = path.join(dir, `${id}.meta.json`);
    alive.add(id);
    const entry = runSync(entryRules(cache.get(id), file, nowMs));
    if (!entry) {
      cache.delete(id);
      continue;
    }
    cache.set(id, entry);
    if (entry.value) out[id] = entry.value;
  }
  for (const id of [...cache.keys()]) if (!alive.has(id)) cache.delete(id);
  return out;
}

export * from './meta-helpers.js';
export { loadMeta };
