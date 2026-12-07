# Ответы по sessionId для пикера (менеджер) — план

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Два loopback-маршрута менеджера, по которым ccfzf-picker показывает вопросы любой сессии и отвечает на них, не поднимая её окно.

**Architecture:** Новый модуль `src/claude-wt/dock/session-answers.js` строит кадр вопросов сессии по sessionId (тексты из `<id>.asked.json`, пункты диалога с экрана WezTerm) и печатает ответ тем же `wezterm cli`, что доска, с теми же проверками экрана, но без требования активного окна. Общие проверки выносятся из `answers.js` в `answer-checks.js`. Маршруты живут в `src/http-server.js` и не зависят от блока `streamdock`.

**Tech Stack:** Node ESM, vitest, `wezterm cli` через `src/claude-wt/wezterm-cli.js`.

**Spec:** `/home/popstas/projects/text/obsidian/home/Notes/claude-wt/Режим ответов в пикере - дизайн.md`. Парный план пикера: `~/projects/js/ccfzf-picker/docs/superpowers/plans/2026-12-06-answers-mode.md`.

## Global Constraints

- Маршруты только для loopback с `Host: 127.0.0.1|localhost` (`isLocalRequest`), иначе 403 `{error: 'Forbidden'}`.
- В запросе нет текста ответа: только `n`, буквы и номер пункта, которые есть в кадре; строку собирает менеджер.
- Ответ на варианты — строкой `1a 2b` (пары через пробел, в порядке `n`) вставкой в **пустое** поле и Enter, когда текст лёг в поле.
- Пункт диалога — цифра без вставки и без Enter, после сверки экрана с кадром (`sameDialog`).
- AskUserQuestion с multiSelect → `kind: 'none'`, `reason: 'диалог с несколькими ответами не поддерживается'`.
- Неясная отправка не повторяется; результат `unclear` с причиной.
- Без `getWindows()` и чтения номера стола в циклах (AGENTS.md, бюджет опроса); фонового опроса у модуля нет — читает только на запрос.
- Ждущие — `waitingSessions` (`dock/waiting.js`) с теми же `childIds`/`dimmedIds`, что у доски, плюс есть вопрос, на который можно ответить. Показ кадра не шлёт `session-seen`.
- Тексты из `asked.json` как есть (хук режет до 300 знаков); нет `asked.json` при живых `choices` — `textMissing: true`, варианты буквами без текста.
- Порядок выкатки: ветка на nb → живая проверка → мерж → nb на master; захват `claude-wt deploy` берёт `deploy-pc.sh`.

## Контракт (общий с планом пикера)

```
GET /claude-wt/session-answers            → самая давняя ждущая с вопросом
GET /claude-wt/session-answers?id=<uuid>  → эта сессия
    &includeSeen=1 (можно и без id)       → в waiting и просмотренные с вопросом
200 {
  version: string,                 // одноразовая, меняется вместе с содержимым кадра
  id: string|null, name: string, state: string, at: number,  // at — lastActivity, сек
  kind: 'choices'|'dialog'|'none',
  reason?: string,                 // у none: 'никто не ждёт', 'нет вопросов', 'агент работает',
                                   // 'окна нет', 'не WezTerm', 'на экране не видно этого ответа',
                                   // 'поле ввода не пустое', 'диалог с несколькими ответами не поддерживается',
                                   // 'диалог разрешения не поддерживается'
  questions?: [{ n: number, text: string|null, options: [{ letter: string, text: string|null }], recommended: string|null }],
  textMissing?: true,
  dialog?: { question: string, options: [{ n: number, text: string }] },
  waiting: [{ id: string, name: string }]   // ждущие с вопросом, самая давняя первой;
                                            // порядок с includeSeen — ниже
}
POST /claude-wt/session-answers/press  {id, version, picks, includeSeen?: true}
  picks у choices: [{ n, letter }] (1+ пар, n и letter из кадра); у dialog: [{ option: n }] (ровно один)
200 { result: 'sent', frame }       // frame — кадр той же сессии после ответа
409 { error: 'stale', frame }       // версия не текущая
400 { error: '<что не так с телом>' }
200 { result: 'refused'|'unclear', reason, frame }
403 { error: 'Forbidden' }          // не loopback
```

### `includeSeen` (07.12)

Настройка пикера «показывать уже просмотренные с вопросами». Флаг — только строгие `includeSeen=1` в query и `"includeSeen": true` в теле; без него и с другими значениями поведение прежнее. В `press` он нужен обязательно: кадр в ответе (`sent`, `refused`, `unclear`, 409) строится с ним, и по его `waiting` пикер переходит дальше.

С флагом снимается только фильтр «просмотрено»: `agentSeen` и тихий ход с уже просмотренным громким итогом. Дети и погашенные в `review`/`idle`, `idle` без уведомления (в том числе после `/compact`), вопрос, на который можно ответить, 3 с после отправки, окно WezTerm и проверка диалога действуют как без флага.

Порядок: сначала те, что попали бы в `waiting` и без флага (включая `agentUnread`), самая давняя первой; за ними добавленные флагом, тоже самая давняя первой. Кадр без `id` — первая из списка, то есть просмотренная только когда непросмотренных нет. Доска StreamDock флаг не использует.

## Review Focus

- Две сессии-тёзки в разных окнах: ответ уходит только в окно с `windowId` этой сессии и только если на экране видна строка из её `marks` — тест в Task 4.
- Человек начал набирать в окне сессии, пока открыт пикер: отказ «поле ввода не пустое», ничего не печатается — тест в Task 4.
- Пока пикер показывал кадр, пришёл новый ответ агента (`choices.id` сменился): 409 с новым кадром, не печать по старым буквам — тест в Task 4.
- Двойное нажатие Enter в пикере: второй POST по той же версии — 409, ответ печатается один раз — тест в Task 4.
- Доска печатает в то же окно в тот же момент: модуль держит одну отправку за раз (`busy` → `refused`, «идёт другая отправка»); пересечение с очередью доски — допустимо, потому что доска печатает только в активное окно, а пикер открыт поверх него; отмечено в логе — тест на `busy` в Task 4.

---

### Task 1: Общие проверки в `answer-checks.js`

**Files:**
- Create: `src/claude-wt/dock/answer-checks.js`
- Modify: `src/claude-wt/dock/answers.js:198-209,326-346` (убрать определения, импортировать)
- Test: `src/claude-wt/dock/answer-checks.test.js`

**Interfaces:**
- Produces: `export { Refusal, refuseIf, squash, awaitsDialog, sameDialog, endsWithText }` — сигнатуры как сейчас в `answers.js`; плюс `dialogQuestionText(found) -> string` (непустой `found.questionText` или `''`).

- [ ] **Step 1: Тест** `answer-checks.test.js`: `awaitsDialog({state:'active', question:true}) === true`, `awaitsDialog({state:'review', question:true}) === false`, `sameDialog(null, a) === false`, `refuseIf(true,'x')` бросает `Refusal` с `message === 'x'`, `dialogQuestionText({questionText:' '}) === ''`.
- [ ] **Step 2:** `npx vitest run src/claude-wt/dock/answer-checks.test.js` — FAIL (модуля нет).
- [ ] **Step 3:** Перенести определения, `answers.js` импортирует их; поведение не меняется.
- [ ] **Step 4:** `npx vitest run src/claude-wt/dock` — PASS (старые тесты доски зелёные).
- [ ] **Step 5:** Commit `refactor(dock): общие проверки ответов в answer-checks.js`.

### Task 2: Тексты вопросов и текст диалога

**Files:**
- Create: `src/claude-wt/asked.js`
- Modify: `src/claude-wt/view.js:222-260` (`claudeWtWindowChoices` — поле `questionText`)
- Test: `src/claude-wt/asked.test.js`, `src/claude-wt/view*.test.js` (соседний тест `claudeWtWindowChoices`)

**Interfaces:**
- Produces: `readAsked(progressDir: string, sessionId: string, choicesId: string) -> { questions: [{n, text, options: {[letter]: text}, recommended}] } | null` — `null`, если файла нет, JSON кривой или `id` не равен `choicesId`. Читает файл заново на каждый вызов (без кеша mtime: SMB, см. скилл claude-wt «mtime на сетевом диске врёт»).
- Produces: `claudeWtWindowChoices(...).questionText: string` — `progress.question` как строка (`''`, если нет); прежнее булево `question` остаётся.

- [ ] **Step 1: Тест** `asked.test.js` во временном каталоге: файл с `id:'c1'` и `readAsked(dir,'s','c1')` → вопросы; `choicesId:'c2'` → `null`; нет файла → `null`; мусор → `null`. Тест `view`: `questionText === 'Что выбрать?'` у прогресса с `question: 'Что выбрать?'`.
- [ ] **Step 2:** запустить — FAIL.
- [ ] **Step 3:** реализовать.
- [ ] **Step 4:** запустить — PASS.
- [ ] **Step 5:** Commit `feat(claude-wt): тексты вопросов из asked.json и questionText`.

### Task 3: multiSelect в `dialogOptions`

**Files:**
- Modify: `src/claude-wt/wezterm-screen.js:137-200` (`dialogOptions` → поле `multi`)
- Create: `src/claude-wt/fixtures/dialog-multiselect.txt` (экран живого диалога)
- Test: соседний тест `wezterm-screen`

**Interfaces:**
- Produces: `dialogOptions(screen).multi: boolean` — пункты с флажком (вид флажка — по фикстуре).

- [ ] **Step 1:** Снять экран живого AskUserQuestion с `multiSelect: true` на nb: в сессии WezTerm попросить агента задать такой вопрос, `wezterm cli get-text` из сессии 1 (схема `schtasks /it`, скилл claude-wt), сохранить в фикстуру. Там же снять обычный AskUserQuestion, если фикстуры ещё нет.
- [ ] **Step 2: Тест:** фикстура multiSelect → `multi === true`; обычный диалог и диалог разрешения → `multi === false`.
- [ ] **Step 3:** запустить — FAIL. **Step 4:** реализовать по виду флажка из фикстуры. **Step 5:** PASS.
- [ ] **Step 6:** Commit `feat(claude-wt): dialogOptions различает диалог с несколькими ответами`.

### Task 4: Модуль `session-answers.js`

**Files:**
- Create: `src/claude-wt/dock/session-answers.js`
- Test: `src/claude-wt/dock/session-answers.test.js` (фейки `winMan`/`wezterm` по образцу `answers.test.js`)

**Interfaces:**
- Consumes: Task 1–3; `waitingSessions` (`dock/waiting.js`); `canAnswer` (`progress-helpers.js`); `pickPane`, `inputBox`, `hasMark`, `dialogOptions` (`wezterm-screen.js`); `isWeztermPath` (`taskbar-helpers.js`); `winMan.claudeWtSessions({openOnly:true})`, `winMan.getWindowById`, `winMan.claudeWtWindowChoices(win, {fresh:true})`, `winMan.getClaudeWtConfig().progressDir`.
- Produces:
  ```js
  createSessionAnswers({ winMan, wezterm, log, childIds = () => new Set(), dimmedIds = () => new Set(),
                         now = Date.now, randomId = randomUUID, sleep })
    -> { frame(id?: string): Promise<Frame>, press({id, version, picks}): Promise<{status, body}> }
  ```
  `Frame` и тела — по разделу «Контракт».

Правила, которые тесты пинят:
- Окно сессии: строка сессии из `claudeWtSessions` с её `windowId` (как `findSession` в `claude-commands.js:101`), `getWindowById` → `isWeztermPath`; `claudeWtWindowChoices` должен вернуть ту же `sessionId`, иначе `none`/«окна нет».
- `kind`: `canAnswer(found)` → `choices`; иначе `awaitsDialog(found)`: пустой `questionText` → `none`/«диалог разрешения не поддерживается»; экран прочитан, `multi` → `none`; иначе `dialog`. Остальное — `none` (`active` → «агент работает», прочее → «нет вопросов»).
- Для `choices` кадр проверяет экран при построении: нет строки из `marks` → `none`/«на экране не видно этого ответа»; `inputBox` не `''` → `none`/«поле ввода не пустое».
- `waiting`: `waitingSessions(sessions, childIds(), dimmedIds())`, оставить те, у кого `choices`-вопрос (`canAnswer`) или диалог с текстом; исключить сессию, на которую этим модулем отправлен ответ меньше `REPLY_HOLD_MS = 3000` назад.
- `version`: на сессию хранится `{content, version}`; новая версия, только когда сменилось содержимое кадра (JSON без `version`). Нажатие принимается только по текущей версии своей сессии; принятое сразу меняет версию (одно нажатие на версию).
- `press` повторяет построение кадра перед печатью и сверяет: та же `choices.id`/тот же диалог (`sameDialog`), `picks` есть в кадре. Последняя проверка экрана и `wezterm.send` — без `await` между ними.
- Одна отправка за раз: во время печати второй `press` → `refused`, «идёт другая отправка».
- Печать `choices`: `wezterm.send(pid, pane, '1a 2b', {paste:true})`, ждать текст в поле (`squash` равны, не дольше 500 мс шагом 50 мс), `'\r'` с `{paste:false}`. Печать диалога: `wezterm.send(pid, pane, '2', {paste:false})`, затем новый кадр.
- Лог — строками `session-answers: …` с сессией, ответом и результатом, как `note()` у доски.

- [ ] **Step 1: Тесты** (имена — утверждения):
  - `кадр choices с текстами из asked.json и waiting самой давней первой`
  - `кадр без asked.json — textMissing и буквы без текстов`
  - `без id — самая давняя ждущая; ждущих нет — none «никто не ждёт»`
  - `диалог разрешения и multiSelect — none с причиной`
  - `версия не меняется без смены содержимого и меняется после принятого нажатия`
  - `press choices печатает «1a 2b» вставкой и Enter после появления в поле`
  - `press по старой версии — 409 с новым кадром, ничего не напечатано`
  - `поле ввода не пустое — refused, ничего не напечатано`
  - `тёзка: в окне другая сессия — refused`
  - `press dialog печатает цифру без Enter после сверки экрана`
  - `второй press во время печати — refused «идёт другая отправка»`
  - `send упал без ясности — unclear, без повтора`
  - `отвеченная сессия выпадает из waiting на 3 с`
- [ ] **Step 2:** `npx vitest run src/claude-wt/dock/session-answers.test.js` — FAIL.
- [ ] **Step 3:** реализовать.
- [ ] **Step 4:** PASS, и `npx vitest run src/claude-wt` — зелёный.
- [ ] **Step 5:** Commit `feat(claude-wt): ответы по sessionId для пикера`.

### Task 5: Маршруты и подключение в службе

**Files:**
- Modify: `src/http-server.js` (пути рядом с `ANSWERS`, обработчик, параметр `sessionAnswers` у `startHttpServer`)
- Modify: `src/mqtt/service.js:106-200` (создать `createSessionAnswers` **вне** условия `dock`, передать `childIds`, `dimmedIds: () => taskbarHide.dimmedSessions()` в виде замыкания, `wezterm: createWezterm()`)
- Modify: `AGENTS.md` или док маршрутов, где описаны `/claude-wt/answers` — две строки про новые пути; `docs/` — то же
- Test: тест `http-server` (по образцу тестов `/claude-wt/answers`)

**Interfaces:**
- Consumes: Task 4.
- Produces: маршруты из «Контракта»; `startHttpServer({ ..., sessionAnswers })`.

- [ ] **Step 1: Тесты:** не loopback → 403; `GET` без id и с id → 200 и кадр; `POST` с кривым телом (нет `version`, `picks` не массив, у dialog два пункта) → 400; 409 пробрасывается; без блока `streamdock` маршруты отвечают.
- [ ] **Step 2:** FAIL. **Step 3:** реализовать. **Step 4:** `npm test` — PASS.
- [ ] **Step 5:** Commit `feat(http): маршруты /claude-wt/session-answers`.

### Task 6: Выкатка на nb и живая проверка

**Files:** нет.

- [ ] **Step 1:** `git push -u origin <ветка>`; `BRANCH=<ветка> ./data/scripts/deploy-pc.sh --no-build` (захват `nb:windows11-manager` берёт скрипт; отказ — написать держателю, не обходить).
- [ ] **Step 2:** В сессии WezTerm на nb получить ответ агента с вопросами `1.`/`a)`. С nb из сессии 1 (схема `schtasks /it` или PowerShell-скрипт через scp, как в скилле claude-wt): `Invoke-RestMethod http://127.0.0.1:9722/claude-wt/session-answers?id=<id>` → `kind: choices`, тексты вопросов. Тот же запрос с другого хоста → 403.
- [ ] **Step 3:** `POST .../press` с `picks:[{n:1,letter:'a'}]` → `result: sent`, в окне сессии ушло `1a`; в логе трея строка `session-answers: …`.
- [ ] **Step 4:** AskUserQuestion в сессии → `kind: dialog`, пункты как на экране; `press {option:1}` выбирает пункт.
- [ ] **Step 5:** `claude-wt deploy check --target nb:windows11-manager --branch <ветка>` (смотреть `headVerified`), мерж PR, на nb `git checkout master && git pull --ff-only`, `claude-wt deploy release` делает скрипт выкатки master; если master сдвинулся — выкатить master.
