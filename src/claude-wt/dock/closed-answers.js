// src/claude-wt/dock/closed-answers.js
/**
 * Итоги самозакрытых сессий в очереди Answer. Список пишет ccfzf
 * (`claude-wt session close --self`): `<progressDir>/self-closed.json`
 * `{items: [{id, name, at, closedAt}]}`, `at` — время итога, секунды.
 * «Прочитано» живёт здесь, в `closed-seen.json` рядом с `statePath`:
 * `{ [id]: at }` — новый итог той же сессии снова непрочитан.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileOps, netReads, runSync } from '../net-reads.js';
import { writeState } from '../state.js';

const KEEP_SEC = 7 * 24 * 3600;
// `GET /waiting` пикер зовёт раз в 5 с: фон службы читает файл с тем же периодом.
const LIST_EVERY_MS = 5000;

const isItem = (it) => Boolean(it) && typeof it.id === 'string' && Boolean(it.id)
  && Number.isFinite(it.at) && Number.isFinite(it.closedAt);

/** Правила чтения списка (`net-reads.js`): при любом сбое пусто. */
function* listRules(file) {
  try {
    const raw = JSON.parse(yield fileOps.read(file));
    return Array.isArray(raw?.items) ? raw.items.filter(isItem) : [];
  } catch {
    return [];
  }
}

/**
 * Непрочитанные закрытые от старых к новым. Не входят: открытая снова (`open`
 * строки), прочитанная по `q`, чьё окно выходило вперёд после итога, ребёнок
 * head, отложенная (`snoozed`) и закрытая больше 7 дней назад.
 */
function closedUnread(items, { rows = [], seen = {}, children = new Set(), snoozed = new Set(), nowSec }) {
  const byId = new Map(rows.map((r) => [r.id, r]));
  return items
    .filter((it) => {
      const row = byId.get(it.id);
      return !row?.open && !children.has(it.id) && !snoozed.has(it.id) && it.closedAt > nowSec - KEEP_SEC
        && !(seen[it.id] >= it.at) && !(row?.focusedAt >= it.at);
    })
    .sort((a, b) => a.at - b.at)
    .map(({ id, name, at }) => ({ id, name: String(name ?? ''), at, closed: true }));
}

function createClosedAnswers({
  winMan, log = () => {}, childIds = () => new Set(), snoozedIds = () => new Set(), now = Date.now,
}) {
  const nowSec = () => Math.floor(now() / 1000);

  function items() {
    const dir = winMan.getClaudeWtConfig?.()?.progressDir;
    if (!dir) return [];
    const file = path.join(dir, 'self-closed.json');
    const net = netReads();
    return net ? net.get(file, () => listRules(file), LIST_EVERY_MS) : runSync(listRules(file));
  }

  function seenFile() {
    const statePath = winMan.getClaudeWtConfig?.()?.statePath;
    return statePath ? path.join(path.dirname(statePath), 'closed-seen.json') : null;
  }

  // Местный диск, и пишет файл только служба: читается без кеша.
  function readSeen() {
    try {
      return JSON.parse(fs.readFileSync(seenFile(), 'utf8')) ?? {};
    } catch {
      return {};
    }
  }

  return {
    unread(rows) {
      const list = items();
      return list.length
        ? closedUnread(list, { rows, seen: readSeen(), children: childIds(), snoozed: snoozedIds(), nowSec: nowSec() })
        : [];
    },

    /**
     * Непрочитанная самозакрытая без фильтра `snoozed` — чтобы кадр Answer
     * отличал её (в т.ч. уже отложенную) от прочитанной `q` из History.
     */
    isUnread(id, rows = []) {
      const matched = items().filter((it) => it.id === id);
      if (!matched.length) return false;
      return closedUnread(matched, { rows, seen: readSeen(), children: childIds(), nowSec: nowSec() }).length > 0;
    },

    /** Запись списка, прочитанная тоже; `null` — сессия не самозакрытая. */
    find: (id) => items().find((it) => it.id === id) ?? null,

    /** Отметить прочитанной; `false` — сессии в списке нет или отметка не записана. */
    markSeen(id) {
      const list = items();
      const item = list.find((it) => it.id === id);
      const file = seenFile();
      if (!item || !file) return false;
      const listed = new Set(list.map((it) => it.id));
      const cutoff = nowSec() - KEEP_SEC;
      const kept = Object.entries(readSeen()).filter(([sid, at]) => at > cutoff || listed.has(sid));
      try {
        writeState(file, { ...Object.fromEntries(kept), [id]: item.at });
      } catch (e) {
        log(`claude-wt closed answers: отметка не записана — ${e.message}`, 'error');
        return false;
      }
      return true;
    },
  };
}

export { closedUnread, createClosedAnswers };
