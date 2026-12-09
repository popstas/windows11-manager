# Аннотации в ответах пикера (`notes`): план

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Цель:** `POST /claude-wt/session-answers/press` принимает необязательную строку `notes` и печатает `1a 2b`, пустую строку и `notes` одним сообщением.

**Архитектура:** вся правка в `src/claude-wt/dock/session-answers.js`. Проверка тела — `badPressBody`, сборка текста — `pickedFrom`, печать и сверка — `type`/`textLanded`. Свёрнутая вставка `[Pasted text #N +M lines]` сверяется по шаблону плашки и числу строк.

**Стек:** Node ESM, vitest.

**Спека:** `~/projects/text/obsidian/home/Notes/claude-wt/Шрифт и аннотации в пикере - head.md`, разделы «Дизайн» → «Контракт менеджера» и «Решения Стаса»; задание coord `co-picker-annotate` 09.12.

## Общие ограничения

- `notes` — необязательная строка, собранная пикером. Текст: `<picks>\n\n<notes>`; при `picks: []` — только `notes`, без ведущих пустых строк. `picks: []` допустим только при непустой `notes` (после `trim`).
- Пустая строка `notes` равна отсутствию поля.
- `notes` в кадре `dialog` — 400. `notes.length > 8000` — 400.
- Управляющие символы, кроме `\n` и `\t`, — 400: C0, DEL, C1 (`\x80-\x9f`, там 8-битный CSI). `\r\n` и `\r` приводятся к `\n` до проверки.
- Кадр `choices` несёт `notesOk: true`.
- Маршрут и доступ не меняются: loopback и `Host: 127.0.0.1`.
- Enter — только после сверки поля; если сверка не прошла, остаётся `unclear`, как сейчас.
- Текст `notes` в лог не пишется, только длина.

## Факты пробы (Claude Code 2.1.340, tmux, bracketed paste, 09.12)

- От 3 переводов строки или ~>800 символов поле показывает плашку `[Pasted text #N +M lines]`, без переводов — `[Pasted text #N]`. M — число `\n`, а `\r\n` даёт 2M. Плашка не бледная, `inputBox` её видит.
- До 2 переводов вставка лежит в поле целиком, строки идут с отступом. `squash` это сравнение выдерживает.
- `!` в начале переводит поле в shell-режим, prompt становится `!` вместо `❯`: `inputBox` → `null` → `unclear`, Enter не уходит.
- `/команда …` в развёрнутой вставке выполняется как команда, в свёрнутой — уходит промптом. `#` — обычный промпт.

## На что смотреть в ревью

1. Чужой текст в поле перед свёрнутой вставкой: поле `чужое[Pasted text #3 +5 lines]` или две плашки — сверка не проходит. Тест в задаче 2.
2. Число строк в плашке не совпадает с текстом (`+2 lines` при 5 переводах) — сверка не проходит. Тест в задаче 2.
3. `\r\n` от пикера: печатается `\n`, в плашке ждём M по `\n`. Тест в задаче 1, M=2·n допускается (WezTerm на Windows может канонизировать в CRLF).
4. Вставка ложится дольше 500 мс (8000 символов через ConPTY и ssh) — `WAIT_MS` поднять до 1500: на успехе ожидание не растёт, растёт только отказ.
5. `!`/`/` в начале при пустых `picks` — решение coord (варианты отправлены 09.12), отдельная задача 3.

---

### Задача 1: тело нажатия и текст ответа

**Файлы:**
- Изменить: `src/claude-wt/dock/session-answers.js` (`badPressBody`, `pickedFrom`, `press`, `remember`)
- Тесты: `src/claude-wt/dock/session-answers.test.js`

**Интерфейсы:**
- `badPressBody(body) → string|null` — проверяет и `notes`.
- `notesOf(body) → string` — `notes` с `\r\n`/`\r` → `\n`, `''`, если поля нет.
- `pickedFrom(seen, picks, notes) → { text, label, option? } | { error }`, где `label` — строка для лога (`1a 2b + аннотации (N симв.)`).

- [ ] Тесты `badPressBody`: `notes: 5` → ошибка; `notes: 'x'.repeat(8001)` → ошибка, 8000 → `null`; `'\x1b[201~'`, `'\x07'`, `'\x9b'` → ошибка; `'a\tb\nc'` и `'a\r\nb'` → `null`; `picks: []` без `notes` или с `'  '` → ошибка, с `'x'` → `null`.
- [ ] Тесты `press`: `picks [1a]` + `notes 'n1\nn2'` → paste `1a\n\nn1\nn2`, затем `\r`; `picks []` + `notes` → paste только `notes`; `notes 'a\r\nb'` → paste `1a\n\na\nb`; `notes` на кадре диалога → 400; кадр `choices` → `notesOk: true`, кадр `dialog`/`none` — без него; лог без текста `notes`.
- [ ] Прогнать: тесты падают.
- [ ] Реализация: `CONTROL = /[\x00-\x08\x0b-\x1f\x7f-\x9f]/`, `NOTES_MAX = 8000`; `notesOk: true` в теле `remember` при `kind === 'choices'`.
- [ ] `npx vitest run src/claude-wt/dock/session-answers.test.js` — зелёный.
- [ ] Коммит `feat(session-answers): notes в нажатии`.

### Задача 2: сверка многострочной и свёрнутой вставки

**Файлы:** те же.

**Интерфейсы:** `landedAs(box, text) → boolean` (чистая, в модуле): `squash(box) === squash(text)` или box целиком — одна плашка `^\[Pasted text #\d+(?: \+(\d+) lines)?\]$`, где M отсутствует при 0 `\n` в тексте, иначе M ∈ {n, 2n}.

- [ ] Тесты `press` через подменённый экран: многострочная развёрнутая (поле с отступами) → `sent`; плашка `+M` с верным M → `sent`; M неверное, `чужое[Pasted…]`, две плашки → `unclear`, Enter не нажат; `[Pasted text #4]` для длинной однострочной → `sent`.
- [ ] Прогнать: падают.
- [ ] Реализация `landedAs`, `textLanded` вызывает её; `WAIT_MS` = 1500.
- [ ] Тесты зелёные, весь `npx vitest run` зелёный.
- [ ] Коммит `feat(session-answers): сверка свёрнутой вставки`.

### Задача 3: `!` и `/` в начале при пустых picks

Coord: сначала проба невидимого префикса, иначе a. Проба: U+200B и U+2060 Claude Code вырезает по первому Enter («Removed 1 invisible character … Enter to send»), Enter съеден. Взято a: при `picks []` `notes` с `!`/`/` в начале (после пробелов) → 400 с английской причиной; `'# x'` печатается. Попутно: невидимые внутри `notes` вычищаются до вставки (их Claude Code вырезал бы тем же съеденным Enter), а после Enter поле проверяется — текст остался, значит `unclear`.

### Задача 4: дока и выкатка

- [ ] `AGENTS.md`, раздел «Ответы из пикера по sessionId»: тело `{id, version, picks, notes?}`, правила `notes`, `notesOk`, сверка плашки, `!`/`/`.
- [ ] Тесты → пуш → `claude-wt review` (≤ 3 прогонов, повтор — `--rejected`) → PR с итогом ревью.
- [ ] Деплой на Windows (по команде coord, не раньше): `BRANCH=feat/answers-notes ./data/scripts/deploy-pc.sh --no-build` — правка только в node. Живая проверка в сессии на nb: многострочная аннотация и свёрнутая вставка доходят одним сообщением, без преждевременного Enter; M в плашке через WezTerm (n или 2n) — сузить `landedAs`, если пришло одно. Проверено — в логе `session-answers: … — sent`, на экране одно сообщение. Замер времени `press` (curl `-w %{time_total}` на 127.0.0.1:9722 с nb): обычный путь ≲ 1 с, предел — 5 с пикера; срок печати 3 с. Мерж — после `claude-wt deploy check`.
