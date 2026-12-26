import fs from 'node:fs';
import path from 'node:path';
import { emptyState, normalizeState, pruneSlots } from './state-helpers.js';
import { renameWithRetry } from '../rename-retry.js';

// Разобранный файл для читателей: в нём тысячи слотов, а службе он нужен по
// нескольку раз в секунду (замер на nb — 772 КБ, 1,3% ядра).
let cache = null;

/**
 * Read the state file. A file broken by a power loss is moved aside as .bak
 * rather than deleted: the daemon must start, but the bytes may still be
 * worth looking at.
 *
 * `cached` — не разбирать файл снова, пока у него те же mtime и размер (файл
 * локальный, mtime честный). Объект тогда общий на всех: только для тех, кто
 * его не правит.
 */
function readState(filePath, { cached = false } = {}) {
  let stat;
  try { stat = fs.statSync(filePath); } catch { return emptyState(); }
  if (cached && cache?.filePath === filePath && cache.mtimeMs === stat.mtimeMs && cache.size === stat.size) {
    return cache.state;
  }
  try {
    const state = normalizeState(JSON.parse(fs.readFileSync(filePath, 'utf8')));
    if (cached) cache = { filePath, mtimeMs: stat.mtimeMs, size: stat.size, state };
    return state;
  } catch (e) {
    console.error(`[claude-wt] broken state file, moving to .bak: ${e.message}`);
    try { fs.renameSync(filePath, `${filePath}.bak`); } catch { /* nothing else to do */ }
    return emptyState();
  }
}

/**
 * Atomic: write a sibling temp file, fsync it, then rename over the target.
 * The fsync is the point of the exercise — the rename is journaled but the
 * data need not be, so without it a power loss can still leave a torn file,
 * and a torn file costs us lastLayout, which is exactly what crash restore
 * needs.
 */
function writeState(filePath, state) {
  if (!filePath) return;
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.tmp`;
  const fd = fs.openSync(tmp, 'w');
  try {
    fs.writeSync(fd, JSON.stringify(state));
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  renameWithRetry(tmp, filePath);
}

/**
 * `pruneSlots` с копией файла перед первым удалением (`<файл>.before-prune`,
 * одна на всё время). Сам файл состояния не пишет — это дело демона. Копия не
 * вышла — ничего не удаляется.
 */
function pruneStateFile(filePath, state, open) {
  const next = pruneSlots(state, open);
  if (next === state) return state;
  try {
    fs.copyFileSync(filePath, `${filePath}.before-prune`, fs.constants.COPYFILE_EXCL);
  } catch (e) {
    if (e.code !== 'EEXIST') {
      console.error(`[claude-wt] no backup of the state file, slots not pruned: ${e.message}`);
      return state;
    }
  }
  const left = Object.keys(next.slots).length;
  console.log(`[claude-wt] pruned ${Object.keys(state.slots).length - left} slot(s) not seen for 7 days, ${left} left`);
  return next;
}

export * from './state-helpers.js';
export { readState, writeState, pruneStateFile };
