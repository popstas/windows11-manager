/**
 * Явные отметки прятания кнопки сессии (`hide`/`show`/`background`), заданные
 * агентом через claude-wt CLI или скрытым запуском. JSON у службы, ключ — sessionId:
 * `{ mode, hwnd?, sawIdle?, name?, inbox?, started?, failed?, since?, at, setAt? }` (`name`,
 * `inbox`, `started`, `failed`, `since` — у отметки скрытого запуска). Журнала спрятанных hwnd нет: старт службы
 * возвращает кнопки всем окнам терминалов. Писатель один — служба; файл
 * читается раз при создании. Записи без обновления дольше KEEP_MS
 * выбрасываются при записи. Устройство — как у session-icons.js.
 */
import fs from 'node:fs';
import path from 'node:path';
import { REPO_ROOT } from './window-icons-helpers.js';
import { writeFileAtomic } from '../commands/write-file-atomic.js';

const KEEP_MS = 30 * 24 * 60 * 60 * 1000;
const MODES = ['hide', 'show', 'background'];

function readEntries(file) {
  try {
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!data || typeof data !== 'object' || Array.isArray(data)) return Object.create(null);
    const out = Object.create(null);
    for (const [id, e] of Object.entries(data)) {
      if (!e || typeof e !== 'object' || !MODES.includes(e.mode)) continue;
      const entry = { mode: e.mode, at: Number(e.at) || 0 };
      if (Number.isFinite(e.hwnd)) entry.hwnd = e.hwnd;
      if (e.sawIdle === true) entry.sawIdle = true;
      if (typeof e.name === 'string' && e.name) entry.name = e.name;
      if (e.boundAgent === true) entry.boundAgent = true;
      if (typeof e.pendingAgent === 'string') entry.pendingAgent = e.pendingAgent;
      if (e.inbox === true) entry.inbox = true;
      if (e.started === true) entry.started = true;
      if (e.failed === true) entry.failed = true;
      if (Number.isFinite(e.setAt)) entry.setAt = e.setAt;
      if (Number.isFinite(e.since)) entry.since = e.since;
      out[id] = entry;
    }
    return out;
  } catch {
    return Object.create(null);
  }
}

// Где служба держит отметки; демон и CLI читают тот же файл, из любого cwd.
const taskbarMarksFile = () => path.join(REPO_ROOT, 'data', 'session-taskbar.json');

let background = { file: '', mtime: 0, ids: new Set(), windows: [] };

// Один statSync на вызов (зовёт тик демона). Нет файла — пусто.
function readBackground(file) {
  try {
    const mtime = fs.statSync(file).mtimeMs;
    if (file !== background.file || mtime !== background.mtime) {
      const entries = Object.entries(readEntries(file)).filter(([, e]) => e.mode === 'background');
      background = {
        file, mtime,
        ids: new Set(entries.map(([id]) => id)),
        windows: entries.filter(([, e]) => (e.pendingAgent || e.boundAgent) && Number.isFinite(e.hwnd))
          .sort(([, a], [, b]) => a.at - b.at)
          .map(([key, e]) => ({ hwnd: e.hwnd, key, pending: Boolean(e.pendingAgent), name: e.name })),
      };
    }
    return background;
  } catch {
    return { ids: new Set(), windows: [] };
  }
}

/**
 * Сессии с отметкой `background` — для списка и файла окон: такая свёрнута, но
 * читателям свёрнутой не называется, иначе пикер и дашборд её погасили бы.
 */
function backgroundIds(file = taskbarMarksFile()) {
  return readBackground(file).ids;
}

/**
 * Окна скрытых запусков codex и agy: заголовок у них может совпасть, и чьё окно,
 * знает только отметка (`markedOwners`). Те же отметки, по которым кнопка идёт
 * по hwnd (`taskbarAgentIds` службы).
 */
function backgroundWindows(file = taskbarMarksFile()) {
  return readBackground(file).windows;
}

function createTaskbarHideStore({ file, now = () => Date.now() }) {
  const entries = readEntries(file);
  let version = 0;

  function write() {
    const t = now();
    for (const [id, e] of Object.entries(entries)) {
      if (t - e.at > KEEP_MS) {
        delete entries[id];
        version += 1;
      }
    }
    fs.mkdirSync(path.dirname(file), { recursive: true });
    writeFileAtomic(file, JSON.stringify(entries, null, 2));
  }

  // `at` — последнее обновление (для KEEP_MS), `setAt` — постановка отметки:
  // служебное, в вид отметки не входит.
  const view = (e) => {
    const out = { ...e };
    delete out.at;
    delete out.setAt;
    return out;
  };

  return {
    get version() { return version; },

    get(id) {
      const e = entries[id];
      return e ? view(e) : undefined;
    },

    set(id, mode) {
      // Повтор `background` не сбрасывает окно и пометки запуска: сессия,
      // запущенная скрытой, ставит отметку себе ещё раз (скилл head-session).
      if (mode === 'background' && entries[id]?.mode === mode) return;
      if (mode === null) delete entries[id];
      else if (MODES.includes(mode)) entries[id] = { mode, at: now(), setAt: now() };
      else throw new Error(`unknown mode ${mode}`);
      version += 1;
      write();
    },

    // Перенос за одну запись, со временем запуска. Повторный дамп после
    // ручного auto не восстановит отметку: ключа spawnId уже нет.
    bindAgents(vendors) {
      let changed = false;
      for (const [id, { spawnId, vendor }] of Object.entries(vendors)) {
        const e = entries[spawnId];
        if (!spawnId || !e?.pendingAgent || e.pendingAgent !== vendor || e.mode !== 'background') continue;
        // attach ещё пишет по spawnId и сам вызывает следующий тик.
        if (!Number.isFinite(e.hwnd)) continue;
        delete entries[spawnId];
        delete e.pendingAgent;
        e.boundAgent = true;
        entries[id] ??= e;
        changed = true;
      }
      if (changed) {
        version += 1;
        write();
      }
    },

    patch(id, fields) {
      const e = entries[id];
      if (!e) return;
      Object.assign(e, fields, { mode: e.mode, at: now(), setAt: e.setAt });
      if (e.setAt === undefined) delete e.setAt;
      version += 1;
      write();
    },

    /** Когда отметку поставили (мс, часы службы); у записей старого файла — нет. */
    setAtOf(id) {
      return entries[id]?.setAt;
    },

    ids() { return Object.keys(entries); },

    clearAll() {
      for (const id of Object.keys(entries)) delete entries[id];
      version += 1;
      write();
    },
  };
}

export { createTaskbarHideStore, taskbarMarksFile, backgroundIds, backgroundWindows, KEEP_MS };
