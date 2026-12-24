// src/claude-wt/asked.js
/**
 * Тексты вопросов последнего ответа: `<progressDir>/<id>.asked.json`.
 *
 * Пишет хук `wt-progress.sh` (`choices.py --asked`) вместе с `choices` в
 * state.json и тем же `id`: `{id, questions: [{n, text, options: {a: "…"},
 * recommended}], message?}`, тексты вопросов и вариантов целиком; `message` —
 * полный текст хода без блока вопросов, его пикер рисует под вопросами. Нужен пикеру: окна сессии
 * за ним не видно, и вопрос показывается целиком.
 *
 * Читается заново на каждый вызов, без кеша по mtime, обычным чтением и
 * через `r+` (readText): каталог лежит на V:, а клиент SMB на nb отдаёт и
 * старый mtime, и старое содержимое при свежем (progress.js). Зовётся только
 * по запросу пикера, не в цикле.
 */
import fs from 'node:fs';
import path from 'node:path';
import { readBypassingCache } from './net-reads.js';
import { isTurnSource } from './vendors.js';

const askedFile = (dir, id) => path.join(dir, `${id}.asked.json`);
const dialogFile = (dir, id) => path.join(dir, `${id}.dialog.json`);
const answerFile = (dir, id) => path.join(dir, `${id}.answer.json`);
const answersFile = (dir, id) => path.join(dir, `${id}.answers.json`);

/**
 * Перед `r+` — обычное чтение. Замер 10.12 на nb: файл, который читали только
 * через `r+`, хук заменил (rm на start, rename на stop) — `r+` ещё 30–40 с
 * отдавал старое содержимое, и кадр шёл с `text: null`. Открытие в другом
 * режиме идёт на сервер и приносит новое, после него и `r+`.
 */
function readText(file) {
  try {
    fs.readFileSync(file);
    return readBypassingCache(file);
  } catch (e) {
    if (e.code === 'ENOENT') return null;
    // Нет права на запись — обычное чтение, кеш клиента может соврать.
    try { return fs.readFileSync(file, 'utf8'); } catch { return null; }
  }
}

/**
 * `{questions, message?}` ответа `choicesId` сессии `sessionId` или `null`: файла нет, JSON
 * кривой, вопросы не списком или файл от другого ответа. У codex-choices
 * дополнительно state.turnId = choicesId = raw.turnId (публикация state последней).
 */
function readAsked(progressDir, sessionId, choicesId, progress = null) {
  if (!progressDir || !sessionId || !choicesId) return null;
  const raw = readJson(askedFile(progressDir, sessionId));
  if (!raw || raw.id !== choicesId || !Array.isArray(raw.questions)) return null;
  if (!sameTurn(raw, progress) || (isTurnSource(progress?.source) && choicesId !== progress.turnId)) return null;
  return withMessage(raw);
}

/**
 * Открытый вызов AskUserQuestion: `<progressDir>/<id>.dialog.json`, пишет хук
 * ccfzf на его tool-start, стирает на tool-done, новом промпте и stop:
 * `{question, toolUseId?, message?, questions: [{header, question, multiSelect,
 * options: [{label, description}]}]}` — `tool_input` вызова и текст хода.
 * `message` хук дописывает позже, перезаписью файла. `{questions, message?, toolUseId?}`
 * или `null`: файла нет, JSON кривой, вопросы не списком или `question` не
 * тот, что в state.json сейчас (файл от другого вызова).
 */
function readDialog(progressDir, sessionId, question) {
  if (!progressDir || !sessionId || !question) return null;
  const raw = readJson(dialogFile(progressDir, sessionId));
  if (!raw || raw.question !== question || !Array.isArray(raw.questions)) return null;
  return { ...withMessage(raw), ...(typeof raw.toolUseId === 'string' && raw.toolUseId ? { toolUseId: raw.toolUseId } : {}) };
}

/**
 * Полный текст последнего ответа для кадра `review` (ADR 0004):
 * `<progressDir>/<id>.answer.json` `{text, at}`. Пишет хук ccfzf на stop любого
 * хода с непустым ответом (до 16 KiB, обрезка с «…»), стирает на start и на
 * stop с пустым ответом. `at` — unix-с, шкала `turnAt` state.json. Текст или
 * `null`: файла нет, JSON кривой, `text` не непустая строка, `at` не число или
 * файл прошлого хода (`at < turnAt`). У codex-choices нужен ещё raw.turnId,
 * совпадающий с опубликованным state.turnId: одного времени недостаточно.
 */
function readAnswer(progressDir, sessionId, turnAt, progress = null) {
  if (!progressDir || !sessionId) return null;
  const raw = readJson(answerFile(progressDir, sessionId));
  if (!raw || typeof raw.text !== 'string' || !raw.text || !Number.isFinite(raw.at)) return null;
  if (!sameTurn(raw, progress)) return null;
  return raw.at >= (Number(turnAt) || 0) ? raw.text : null;
}

/**
 * История значимых ответов сессии: `<progressDir>/<id>.answers.json`
 * `{items: [{id, at, kind: 'questions'|'marked', …}]}`, от старых к новым.
 * Пишет хук ccfzf на stop (только Claude Code). `[]` при любом сбое, кривые
 * пункты отброшены.
 */
function readAnswers(progressDir, sessionId) {
  if (!progressDir || !/^[\w-]+$/.test(sessionId ?? '')) return [];
  const raw = readJson(answersFile(progressDir, sessionId));
  return Array.isArray(raw?.items) ? raw.items.filter(isItem) : [];
}

const isQuestion = (q) => Boolean(q) && Number.isInteger(q.n)
  && Boolean(q.options) && typeof q.options === 'object' && Object.keys(q.options).length > 0;
// `live` — занятое имя текущего кадра.
const isItem = (it) => Boolean(it) && typeof it.id === 'string' && Boolean(it.id) && it.id !== 'live'
  && Number.isFinite(it.at)
  && ((it.kind === 'questions' && Array.isArray(it.questions) && it.questions.length > 0 && it.questions.every(isQuestion))
    || (it.kind === 'marked' && typeof it.text === 'string' && Boolean(it.text)));

// Codex and agy publish data before state. A timestamp alone can accept the next
// turn's file while state still names the old turn (or a stale SMB copy).
const sameTurn = (raw, progress) => !isTurnSource(progress?.source)
  || (typeof progress.turnId === 'string' && Boolean(progress.turnId) && raw.turnId === progress.turnId);

function readJson(file) {
  const text = readText(file);
  if (text === null) return null;
  try { return JSON.parse(text); } catch { return null; }
}

// Текст хода без блока вопросов (хук режет до ~16 КБ); не строка или пусто — нет.
const withMessage = (raw) => ({
  questions: raw.questions, ...(typeof raw.message === 'string' && raw.message ? { message: raw.message } : {}),
});

export { readAsked, readDialog, readAnswer, readAnswers };
