# Кадр `dialog` из `<id>.dialog.json` — план

> **For agentic workers:** REQUIRED SUB-SKILL: superpowers:executing-plans. Steps use checkbox (`- [ ]`) syntax.

**Goal:** кадр `dialog` у `GET /claude-wt/session-answers` берёт вопрос, пункты и `message` (текст хода) из файла хука `<progressDir>/<id>.dialog.json`, а не только с экрана WezTerm; нажатие работает и тогда, когда диалог в низком окне прокручен (решение п.2 — Task 3).

**Architecture:** `readDialog` рядом с `readAsked` (`src/claude-wt/asked.js`, то же чтение `readBypassingCache` без кеша); `inspect` в `session-answers.js` в ветке `dialog` читает файл и сверяет вкладку по подписям пунктов на экране; `remember` уже кладёт `message` в тело кадра, смена текста даёт новую версию.

**Spec:** задание head `co-picker-tables` 09.12 (B2); разбор «Текст хода в кадре dialog - разбор» (решения Стаса 09.12 1a, 2a); tasks.md «отвечать из пикера и с доски на AskUserQuestion, когда диалог прокручен в низком окне».

## Global Constraints

- Контракт файла (решён head, менять только через него): `{question, toolUseId?, message?, questions: [{header, question, multiSelect, options: [{label, description}]}]}`. `question` — ровно `question` из state.json; `message` может появиться позже (хук дописывает его атомарной перезаписью до ~1,5 с).
- Файл не тот (`question` ≠ `ask.question`), JSON кривой, `questions` не список — как будто файла нет: старое поведение по экрану, без падения.
- `<id>.asked.json` и его инвариант «файл есть ⇔ choices» не трогать; в `ccfzf --state` ничего не добавлять; доска (`answers.js`) файл не читает.
- Форма кадра для пикера не меняется: `dialog: {question, options: [{n, text}]}` плюс `message?`, как у `choices`. Описания пунктов (`description`) в кадр не идут — пикер их не рисует.
- Печать в чужой терминал: цифра без Enter, перед ней экран сверяется. Как сверять, когда диалога на экране нет, — решение head (Task 3).

## Review Focus

- Вкладку AskUserQuestion из нескольких вопросов определяют подписи пунктов на экране: подошёл ровно один вопрос файла — кадр из него; ни одного или два — пункты с экрана, как раньше. Номер вкладки не берётся из файла: хук его не знает.
- Подпись на экране — первая строка пункта (`dialogOptions` переносы не берёт): у целого диалога вкладку выбирает префикс без пробелов (`squash(label).startsWith(squash(screen))`, пустая не подходит), нажатие сторожит `sameDialog`; у прокрученного (ADR 0003) — равенство без пробелов.
- `message` приходит позже вопроса: та же сессия, тот же вопрос, новое содержимое кадра → новая версия, нажатие по старой — 409. Закреплено тестом.

---

### Task 1: `readDialog` — чтение файла

**Files:** `src/claude-wt/asked.js`, `src/claude-wt/asked.test.js`.

**Interfaces:** `readDialog(progressDir, sessionId, question) → {questions, message?} | null`.

- [ ] Тесты: файл того же `question` → `{questions, message}`; без `message`/пустой/не строка → без ключа; чужой `question`, кривой JSON, `questions` не список, файла нет, пустые аргументы → `null`.
- [ ] Прогнать `npx vitest run src/claude-wt/asked.test.js` → FAIL.
- [ ] Код по образцу `readAsked`: путь `<dir>/<id>.dialog.json`, `raw.question === question`, `Array.isArray(raw.questions)`.
- [ ] PASS, коммит.

### Task 2: кадр `dialog` из файла

**Files:** `src/claude-wt/dock/session-answers.js`, `src/claude-wt/dock/session-answers.test.js`.

**Interfaces:** `createSessionAnswers({…, readDialog})`; кадр `dialog` → `{dialog: {question, options: [{n, text}]}, message?}`.

- [ ] Тесты: файл с `message` → `message` в кадре, вопрос и подписи из файла; чужой `question` → как раньше, без `message`; кривые элементы `questions` не роняют кадр; файл без `message`, потом с ним → версия сменилась, нажатие по старой — 409; нет файла → как раньше; две вкладки — кадр второй по подписям на экране; `multiSelect` у найденной вкладки → `none`.
- [ ] FAIL → код в ветке `dialog` у `inspect`: `readDialog(progressDir, id, ask.question)`; `message` в `seen`; вкладка по подписям — кадр из неё.
- [ ] PASS; `npm test`, `npm run lint`; коммит.

### Task 3: нажатие на прокрученный диалог (ADR 0003, решение head 09.12)

- [x] Первая редакция ADR (верх за краем экрана, «Type something» виден) — отвергнута: живые снимки nb показали, что Claude Code прокручивает список внутри диалога.
- [x] Правило по снимкам 2.1.340 (`fixtures/dialog-single-v340*.txt`, `dialog-multiselect-scrolled.txt`): `scrolledDialog` + сверка `Ask · <header>`, вопроса и подписей с файлом; ADR 0003 заменён текстом head.
- [x] Тесты: прокрученный с файлом и без, скрытый пункт печатается, разрешение Yes/No, header/вопрос/подпись не те, перенос вопроса, две одинаковые вкладки, multiSelect, экран не сменился — `unclear`, курсор на «Type something else».

### Task 4: документация

- [x] AGENTS.md, абзац «Ответы из пикера по sessionId»: источник кадра `dialog`, файл, сверка, версия по `message`, прокрученный диалог.

### Task 5: ревью codex и PR

- [ ] `claude-wt review`; CRITICAL/MAJOR проверить по коду, настоящие поправить; итог — в описание PR.
- [ ] Пуш, PR в master. Мерж и выкатку делает head.

### Task 6: Деплой на Windows (делает head после ока)

- Выкатка: `BRANCH=feat/dialog-frame ./data/scripts/deploy-pc.sh --no-build` (только node).
- Проверка вживую: на nb `curl -s 'http://127.0.0.1:9722/claude-wt/session-answers?id=<сессия на AskUserQuestion>'` при хуке ccfzf B1 (feat/dialog-hook) — в кадре `dialog` есть `message`, вопрос и подписи из файла; без нового хука — кадр как раньше.
