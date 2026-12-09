# Кадр `review` режима ответов — план

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** режим ответов пикера (`/claude-wt/session-answers`) отдаёт готовые сессии без вопросов кадром `review` с полным текстом последнего ответа и принимает в них свободный текст `notes`.

**Architecture:** правило «готова» — в `waiting.js` (правило доски, без `includeSeen`), решение — у `waitingOf`/`inspect` в `session-answers.js`, `askOf(found, { ready })` строит `{kind:'review', identity:'review:<turnAt>'}`. Текст — из `<progressDir>/<id>.answer.json` (новый `readAnswer` в `asked.js`), экран кадр не читает, только нажатие. Печать — общий путь `choices` (вставка, Enter, проверка поля), отвеченное — по `identity`.

**Tech Stack:** Node.js ESM, vitest.

**Spec:** `/home/popstas/projects/text/obsidian/home/Notes/claude-wt/Проверка готовых сессий в пикере - дизайн.md`, раздел «windows11-manager: кадр `review`»; контракты A↔B и B↔C — в задании координатора co-review-frame (`~/.ccfzf/prompts/e00742e9-bca1-41e0-9411-def3c9763600.task.md`).

## Global Constraints

- Файл ответа: `<progressDir>/<sessionId>.answer.json`, `{"text": "<до 16 KiB, обрезка с «…»>", "at": <unix-с, шкала turnAt>}`; свежий, только если `at >= turnAt`; читать `readBypassingCache` без кеша (как asked.js).
- Кадр: `{version, id, name, state, at, kind: 'review', text, textFrom: 'answer'|'summary', notesOk: true, waiting}`, без `questions`. `identity` = `review:<turnAt>`, наружу не идёт.
- Нажатие: `POST /claude-wt/session-answers/press` `{id, version, picks: [], notes}`; результаты как у `choices`: `sent`, `409 stale`, `refused`, `unclear`; после отправки и при повторе — `none` «ответ отправлен».
- Готовые в `waiting`: непросмотренные, не тихий ход, не дети head, не погашенные, и при `includeSeen` тоже. `includeSeen` ослабляет «просмотрено» только у сессий с вопросами (`agentAsks` или вопрос/диалог).
- Бюджет опроса: кадр `review` экран WezTerm не читает; экран — только в нажатии.
- Кадры `choices` и `dialog` не меняются (те же поля и версии).

## Review Focus

1. Сессия в `review` с вариантами (`agentAsks`) просмотрена, `includeSeen` — остаётся в `waiting` как `choices` (не путать «готовая» и «состояние review»). Тест в Task 1.
2. Ответ набирали дольше минуты: `review` → `idle` по `attention`, `lastActivity` сдвинулся — версия та же, нажатие проходит. Тест в Task 3.
3. `answer.json` прошлого хода (`at < turnAt`), кривой JSON, `text` не строка/пустой — `summary`, `textFrom: 'summary'`. Тест в Task 2.
4. Тёзка с тем же заголовком среди открытых — `none` (метки нет, сверить окно нечем), в `waiting` не входит. Тест в Task 3.
5. Сессия начала новый ход между кадром и Enter (`turnAt` сменился или `active`) — `stale`, Enter не жмётся. Тест в Task 3.

---

### Task 1: правило готовых в `isWaiting`

**Files:**
- Modify: `src/claude-wt/dock/waiting.js` (`isWaiting`, шапка-комментарий)
- Test: `src/claude-wt/dock/waiting.test.js` (блок `includeSeen`)

**Interfaces:**
- Produces: `isWaiting(s, children, dimmed, { includeSeen })` — `includeSeen` снимает «просмотрено»/тихий ход только если `asks || s.agentAsks === true`. Экспорт `readyWaits(s, children, dimmed)` — ветка готовых по правилу доски (review/idle после attention, `agentUnread` сильнее, дети/погашенные/просмотренные/тихие — нет), без флага.

- [ ] **Step 1: тесты.** В `describe('includeSeen…')`: существующие кейсы `review` и `idle после уведомления` — с `agentAsks: true` (как сейчас — ждут только с флагом). Новые:
  - `готовая без вопросов просмотренная не ждёт и с флагом`: `isWaiting(s({agentSeen:true}), none, none, withSeen)` → `false`; то же для `{agentState:'idle', agentEvent:'attention', agentSeen:true}`.
  - `тихая готовая без вопросов не ждёт и с флагом`: `s({agentQuiet:true})` → `false` с флагом; с `agentAsks:true` → `true`.
  - `готовая непросмотренная с флагом ждёт`: `s()` с флагом → `true`.
  - тест «тихий ход … просмотренным громким итогом» и «один список по давности» — строкам с `agentSeen`/`agentQuiet` добавить `agentAsks: true`, ожидания прежние.
- [ ] **Step 2:** `npx vitest run src/claude-wt/dock/waiting.test.js` — новые падают.
- [ ] **Step 3:** реализовать: `relax = includeSeen && (asks || s.agentAsks === true)`; ветка готовых — через `readyWaits` с `seen = !relax && agentSeen`, тихий — `!relax && quietHidesButton(s)`.
- [ ] **Step 4:** тесты зелёные.
- [ ] **Step 5:** коммит `feat(waiting): includeSeen не возвращает просмотренные готовые без вопросов`.

### Task 2: `readAnswer` и `turnAt`/`summary` в `claudeWtWindowChoices`

**Files:**
- Modify: `src/claude-wt/asked.js` (+ `readAnswer`), `src/claude-wt/view.js` (`claudeWtWindowChoices`: поля `turnAt`, `summary`)
- Test: `src/claude-wt/asked.test.js`, `src/claude-wt/view-agents.test.js`

**Interfaces:**
- Produces: `readAnswer(progressDir, sessionId, turnAt) -> string | null` — `text` файла, если JSON объект, `text` непустая строка, `at` число и `at >= turnAt`; иначе `null`. `claudeWtWindowChoices(...)` возвращает ещё `turnAt: number` (0 — нет поля) и `summary: string`.

- [ ] **Step 1: тесты** `asked.test.js` (тем же способом, что тесты `readAsked`, во временном каталоге): свежий файл → текст; `at < turnAt` → `null`; `at === turnAt` → текст; нет файла, кривой JSON, `text: ''`, `text: 5`, `at` не число → `null`. `view-agents.test.js`: `claudeWtWindowChoices` отдаёт `turnAt` и `summary` из state.json.
- [ ] **Step 2:** падают.
- [ ] **Step 3:** реализовать (`readJson`/`readText` уже есть); комментарий к `readAnswer` — контракт хука A (пишет на stop, стирает на start и пустом stop, 16 KiB).
- [ ] **Step 4:** зелёные. **Step 5:** коммит `feat(claude-wt): readAnswer — текст последнего ответа из <id>.answer.json`.

### Task 3: кадр `review` и нажатие в `session-answers.js`

**Files:**
- Modify: `src/claude-wt/dock/session-answers.js` (`askable`, `askOf`, `waitingOf`, `inspect`, `remember`, `pickedFrom`, `press`, `type`, `recheck`, шапка)
- Test: `src/claude-wt/dock/session-answers.test.js` (новый `describe('createSessionAnswers: review')`)

**Interfaces:**
- Consumes: `readyWaits` (Task 1), `readAnswer`, `found.turnAt`, `found.summary` (Task 2).
- Produces: deps `createSessionAnswers({ …, readAnswer })`; `askOf(found, { ready = false } = {})` — после `choices`/`dialog`: `ready && (state === 'idle' || state === 'review')` → `{kind:'review', identity:`review:${found.turnAt}`}`.

Решения:
- `waitingOf`: строка проходит, если `askable(s) || readyWaits(s, childIds(), dimmedIds())`; не-`agentAsks` идут через `inspect` (как диалоги), `none` — не в списке.
- `inspect(id, rows, { fresh, press })`: `ready = press ? true : readyWaits(row, …)` (в нажатии решают состояние и `turnAt`, не отметка «просмотрено»). Отвеченное: `answered.get(id) === ask.identity` → `none('ответ отправлен')` для `choices` и `review` (Map `answeredChoices` хранит identity). Тёзка (`sameTitle`) — `none` и для `review`. `review` без `press` возвращает `{base, kind:'review', ask, text, textFrom}` без чтения экрана; с `press` — читает экран: поля нет / не пустое → `none` с причинами `choices`.
- `remember`: `text`, `textFrom`, `notesOk: true` для `review`.
- `pickedFrom`: `review` — `picks` должен быть пуст, иначе 400 `у готовой сессии только notes`; `text = notes`.
- `type`: `inspect(..., { fresh: true, press: true })`; ветка печати `choices` общая для `review`; после Enter — `answeredChoices.set(id, seen.ask.identity)`. `recheck` — `askOf(found, { ready: true })`.
- Лог: `ответ` для `choices`/`review`, `пункт диалога` для `dialog`.

- [ ] **Step 1: тесты** (строка `row(..., { agentAsks: false, agentState: 'review' })`, `found` с `choices: null, turnAt: 500, summary: 'Сводка'`, `readAnswer` в deps):
  - `готовая без вопросов — кадр review с текстом файла`: `toEqual({version, id, name, state:'review', at, kind:'review', text:'Полный ответ', textFrom:'answer', notesOk:true, waiting:[…]})`; `wezterm.list`/`getText` не вызваны.
  - `нет файла — summary`: `text:'Сводка', textFrom:'summary'`.
  - `готовые в waiting: непросмотренная да; просмотренная нет и с includeSeen; тихая, ребёнок head, погашенная — нет`.
  - `idle по attention с новым lastActivity: версия та же, нажатие sent` — после кадра `state:'idle'`, `agentEvent:'attention'`, `lastActivity` +60; press `{picks:[], notes:'ок, дальше'}` → `sent`, напечатано `'ок, дальше'` вставкой и `'\r'`.
  - `после отправки — none «ответ отправлен»; повторная отправка — none`: кадр после press `kind:'none', reason:'ответ отправлен'`; второй press по новой версии → `refused` с этой причиной, `send` не вызван.
  - `turnAt сменился до Enter — stale`: `world.fresh` с `turnAt: 600` → 409, `send` не вызван. `state: 'active'` → 409.
  - `поле ввода не пустое — refused`; `тёзка — none, не в waiting`; `picks не пуст — 400`; `notes с / — 400`.
  - `кадры choices и dialog не изменились`: существующие тесты кадра `choices`/`dialog` проходят без правок (сторож — сами они).
- [ ] **Step 2:** падают. **Step 3:** реализовать. **Step 4:** `npm test` — весь репо зелёный, `npm run lint` чистый.
- [ ] **Step 5:** коммит `feat(session-answers): кадр review — готовые сессии без вопросов`.

### Task 4: документация и ADR

**Files:**
- Create: `docs/adr/0004-review-frame.md` (текст координатора дословно)
- Modify: `AGENTS.md`, раздел «Ответы из пикера по sessionId» (маршруты/`waiting`/`includeSeen`/печать — про кадр `review`, `answer.json`, ссылку на ADR 0004). Правило `docs/rules/answers-mode.md` живёт в ccfzf-picker, не здесь (сообщено координатору).

- [ ] **Step 1:** ADR и правка AGENTS.md. **Step 2:** коммит `docs: ADR 0004 и правило кадра review`.

### Task 5: ревью, PR, выкатка ветки

- [ ] `npm test` зелёный → ревью codex (`claude-wt review`, `~/.claude/skills/head-session/codex.md`), CRITICAL/MAJOR проверить и поправить.
- [ ] `git push -u origin feat/review-frame`, `gh pr create` (что сделано, тесты, как проверить, итог ревью codex). Мерж и деплой — не делать.
- [ ] Деплой на Windows (по команде координатора): `BRANCH=feat/review-frame ./data/scripts/deploy-pc.sh --no-build` из основного каталога (захват `nb:windows11-manager`, отказ не обходить). Проверка, что доехало: в логе `C:\projects\js\windows11-manager\data\windows11-manager.log` служба перезапущена, `git rev-parse HEAD` на nb = HEAD ветки; `curl -s 127.0.0.1:9722/claude-wt/session-answers` на nb отдаёт готовую сессию кадром `review` (если такая есть). Без пикера C кадр вживую не нажимается — это проверка C.

## Отступления от плана (по итогам ревью advisor и codex)

- Текст answer.json читается только у цели кадра (`withText` в `frame`), не в `inspect`: бюджет опроса.
- `answeredChoices` → `answeredIds` (identity `choices:<id>` / `review:<turnAt>`).
- `state` не входит в версию кадра `review`: иначе `review` → `idle` по `attention` давал бы новую версию и 409.
- Просмотренная готовая по id — кадр `review` (`readyWaits(..., { seenOk: true })`), как просмотренный вопрос; в `waiting` её нет.
- Нажатие `review`: окно то же hwnd, что у последней сборки кадра; обход окон — тёзка с тем же заголовком, сбой перечисления или своего окна нет в списке → `refused`; текст кадра (answer.json или `summary`) перечитывается перед вставкой (409) и перед Enter (`unclear`): хук не двигает `turnAt` на `<task-notification>`.
