// src/claude-wt/asked.js
/**
 * Тексты вопросов последнего ответа: `<progressDir>/<id>.asked.json`.
 *
 * Пишет хук `wt-progress.sh` (`choices.py --asked`) вместе с `choices` в
 * state.json и тем же `id`: `{id, questions: [{n, text, options: {a: "…"},
 * recommended}]}`, тексты хук режет до 300 знаков. Нужен пикеру: окна сессии
 * за ним не видно, и вопрос показывается целиком.
 *
 * Читается заново на каждый вызов, без кеша по mtime, и через `r+`: каталог
 * лежит на V:, а клиент SMB на nb отдаёт и старый mtime, и старое содержимое
 * при свежем (progress.js). Зовётся только по запросу пикера, не в цикле.
 */
import fs from 'node:fs';
import path from 'node:path';
import { readBypassingCache } from './net-reads.js';

const askedFile = (dir, id) => path.join(dir, `${id}.asked.json`);

function readText(file) {
  try {
    return readBypassingCache(file);
  } catch (e) {
    if (e.code === 'ENOENT') return null;
    // Нет права на запись — обычное чтение, кеш клиента может соврать.
    try { return fs.readFileSync(file, 'utf8'); } catch { return null; }
  }
}

/**
 * Вопросы ответа `choicesId` сессии `sessionId` или `null`: файла нет, JSON
 * кривой, вопросы не списком или файл от другого ответа.
 */
function readAsked(progressDir, sessionId, choicesId) {
  if (!progressDir || !sessionId || !choicesId) return null;
  const text = readText(askedFile(progressDir, sessionId));
  if (text === null) return null;
  let raw;
  try { raw = JSON.parse(text); } catch { return null; }
  if (!raw || raw.id !== choicesId || !Array.isArray(raw.questions)) return null;
  return { questions: raw.questions };
}

export { readAsked };
