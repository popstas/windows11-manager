/**
 * Отложенные сессии (snooze) для файла трекера. Наборы пикеров принимает служба
 * MQTT и держит в `data/snooze-wakes.json` (`src/mqtt/taskbar.js`):
 * `{ from: { id: at | { at, unread } } }`. Демон — другой процесс, поэтому
 * читает их из файла.
 */
import fs from 'node:fs';
import path from 'node:path';
import { REPO_ROOT } from './window-icons-helpers.js';

const snoozeWakesFile = () => path.join(REPO_ROOT, 'data', 'snooze-wakes.json');

let cache = { file: '', mtime: 0, wakes: new Map() };

/** Наборы всех отправителей в одну карту: для одного id побеждает больший `at`. */
function mergeSets(data) {
  const wakes = new Map();
  for (const set of Object.values(data ?? {})) {
    for (const [id, raw] of Object.entries(set ?? {})) {
      const at = Number(typeof raw === 'object' ? raw?.at : raw);
      if (Number.isFinite(at) && at > (wakes.get(id) ?? 0)) wakes.set(id, at);
    }
  }
  return wakes;
}

/**
 * `{ [sessionId]: untilSec }` — только сроки в будущем. Один statSync на вызов
 * (зовёт тик демона), разбор — по новому mtime. Нет файла или он не читается —
 * пусто.
 */
function snoozedUntil(file = snoozeWakesFile(), nowSec = Date.now() / 1000) {
  try {
    const mtime = fs.statSync(file).mtimeMs;
    if (file !== cache.file || mtime !== cache.mtime) {
      cache = { file, mtime, wakes: mergeSets(JSON.parse(fs.readFileSync(file, 'utf8'))) };
    }
  } catch {
    return {};
  }
  return Object.fromEntries([...cache.wakes].filter(([, at]) => at > nowSec));
}

export { snoozedUntil, snoozeWakesFile };
