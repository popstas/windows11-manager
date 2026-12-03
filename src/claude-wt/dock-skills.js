/**
 * Выученные скиллы доски StreamDock: `dock-skills.json` рядом с состояниями
 * хуков (`<progressDir>/dock-skills.json`, с Windows —
 * `V:/.claude/claude-wt/dock-skills.json`). Пишет ccfzf на pc-virt: там
 * журнал команд и список скиллов, ранжирование и исключения шума уже сделаны
 * (решение coord 03.12). Здесь только чтение и разбор.
 *
 * Читается, только когда доска просит кадр (`claudeWtWindowChoices`), не в
 * тике демона (бюджет опроса, AGENTS.md). Срок годности `MAX_AGE_MS`: файл
 * меняется редко, а mtime на сетевом диске врёт (см. `sessions.js`), поэтому
 * перечитывается по сроку и через `r+` (мимо кеша клиента SMB). Нет файла или
 * он кривой — выученных нет, остальной ряд работает.
 */
import fs from 'node:fs';
import path from 'node:path';
import { netReads, runSync } from './net-reads.js';
import { normalizeDockSkills } from './project-helpers.js';

const MAX_AGE_MS = 30_000;
const FILE_NAME = 'dock-skills.json';

const readOp = (file) => ({
  sync: () => {
    const fd = fs.openSync(file, 'r+');
    try {
      return fs.readFileSync(fd, 'utf8');
    } finally {
      fs.closeSync(fd);
    }
  },
  async: async () => {
    const handle = await fs.promises.open(file, 'r+');
    try {
      return await handle.readFile('utf8');
    } finally {
      await handle.close();
    }
  },
});

/** Правила чтения (`net-reads.js`): прежняя запись, пока не вышел срок, иначе файл заново. */
function* skillsRules(hit, file, nowMs, aheadMs = 0) {
  if (hit && nowMs - hit.readAt < MAX_AGE_MS - aheadMs) return hit;
  let value = {};
  try {
    value = normalizeDockSkills(JSON.parse(yield readOp(file)));
  } catch {
    // Нет файла (ccfzf старше выученных списков) или он пишется — пусто.
  }
  return { readAt: nowMs, value };
}

let cache = null;
let cachedFile = '';

/** `{<cwd>: {start, done}}` из файла каталога `dir`; без каталога — пусто. */
function loadDockSkills(dir, nowMs = Date.now()) {
  if (!dir) return {};
  const file = path.join(dir, FILE_NAME);
  const net = netReads();
  if (net) {
    return net.get(file, (hit, at, aheadMs) => skillsRules(hit, file, at, aheadMs), MAX_AGE_MS)?.value ?? {};
  }
  if (cachedFile !== file) {
    cache = null;
    cachedFile = file;
  }
  cache = runSync(skillsRules(cache, file, nowMs));
  return cache.value;
}

/** Выученные скиллы проекта для фазы: `[{label, text}]`. */
function learnedFor(skills, owner, phase) {
  return (owner && skills?.[owner]?.[phase]) || [];
}

export { loadDockSkills, learnedFor, skillsRules };
