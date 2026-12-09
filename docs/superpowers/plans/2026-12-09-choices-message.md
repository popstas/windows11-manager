# `message` в кадре `choices` — план

> **For agentic workers:** REQUIRED SUB-SKILL: superpowers:executing-plans. Steps use checkbox (`- [ ]`) syntax.

**Goal:** кадр `choices` у `GET /claude-wt/session-answers` отдаёт `message` — полный текст хода из asked.json — для пикера.

**Architecture:** `readAsked` (`src/claude-wt/asked.js`) возвращает `{questions, message?}`; `inspect` в `session-answers.js` кладёт `message` в кадр, `remember` — в тело кадра.

**Spec:** нота «Хвосты claude-wt - head», «Дизайн», пункт 1b; задание coord `co-wt-backlog` 09.12, пункт B3.

## Global Constraints

- Контракт ccfzf: asked.json = `{id, questions, message?}`, `message` — текст хода без блока вопросов, до ~16 КБ.
- `message` не строка или пустая строка — поля в кадре нет. Берётся только из asked того же `choices.id` (это уже делает `readAsked`).
- Кадр доски (`answers.js`, `render-answers.js`) `readAsked` не зовёт, его ETag не меняется.

## Review Focus

- `message` из одних пробелов: считается непустой строкой и уходит как есть. Хук режет и чистит текст сам, менеджер его не трогает.
- Сменился только `message` при том же `choices.id`: версия кадра новая, как при смене текстов вопросов (`content` в `remember`). Это закреплено тестом.
- Тело кадра не пишется в лог (`handleSessionAnswers` в `http-server.js` логирует только ошибки). Проверить grep'ом.

---

### Task 1: `message` из asked.json до кадра

**Files:** `src/claude-wt/asked.js`, `src/claude-wt/asked.test.js`, `src/claude-wt/dock/session-answers.js`, `src/claude-wt/dock/session-answers.test.js`, `AGENTS.md` (абзац о session-answers).

**Interfaces:** `readAsked(dir, sessionId, choicesId) → {questions, message?} | null`; кадр `choices` → `{…, questions, message?, …}`.

- [ ] Тесты `asked.test.js`: `message: 'текст'` → `{questions, message: 'текст'}`; `message: ''`, `5`, `null` → `{questions}` без ключа.
- [ ] Тесты `session-answers.test.js`: asked с `message` → `frame.message === 'текст'`; без него → `'message' in frame === false`; смена только `message` → новая `version`; кадр `none`/`dialog` без `message`.
- [ ] Прогнать: `npx vitest run src/claude-wt/asked.test.js src/claude-wt/dock/session-answers.test.js` → FAIL.
- [ ] Код: в `readAsked` — `...(typeof raw.message === 'string' && raw.message ? { message: raw.message } : {})`; в `inspect` — `message` из `asked` в результат `choices`; в `remember` — `...(seen.message ? { message: seen.message } : {})`.
- [ ] Прогнать тесты → PASS; `npm test`, `npm run lint`.
- [ ] Коммит.

### Task 2: Деплой на Windows (делает coord после ока)

- Выкатка: `BRANCH=feat/choices-message ./data/scripts/deploy-pc.sh --no-build` (только node).
- Проверка вживую: на nb `curl -s 'http://127.0.0.1:9722/claude-wt/session-answers?id=<сессия с вопросами>'` после хука ccfzf с `message` — в ответе есть `message`; без нового хука — поля нет, пикер работает как раньше.
