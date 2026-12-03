# Команды на доске StreamDock — план реализации

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** когда у сессии активного окна WezTerm нет вопросов, а сама она в review/idle, клавиши ответов 1–5 показывают команды проекта и общие и по нажатию вставляют `<text>\n` в пустое поле ввода, ничего не отправляя.

**Architecture:** конфиг разбирается в `mergeClaudeWtConfig` (`dockCommands`, `projects[].commands`). Список для сессии собирает чистая `dockCommandsFor` в `project-helpers.js`. `claudeWtWindowChoices` (`view.js`) отдаёт его вместе с `cwd`/`projectCwd`. `answers.js` получает новый вид действия `command`, нажатие идёт прежним путём: версия, очередь, пауза, `checkSession`, `checkScreen`.

**Tech Stack:** Node.js ESM, vitest.

**Spec:** `docs/superpowers/specs/2026-12-03-dock-commands-design.md`

## Global Constraints

- Клавиш ответов пять: `KEYS = [1, 2, 3, 4, 5]`, и для вопросов (`1e`), и для команд; шестая команда и дальше не показываются.
- Список на доске = `projects[].commands` + `claudeWt.dockCommands`, по порядку; дубль по `text` убирается, остаётся первое вхождение. `commands: []` у проекта = ключа нет.
- Проект сессии — точным совпадением `p.cwd === (projectCwd || cwd)`, как `projectFor` в `window-icons-helpers.js`.
- Перевод строки — вставкой: действие `{ kind: 'command', label, text: `${text}\n`, paste: true }`.
- Перед печатью команды: то же окно активно, окно WezTerm, та же сессия, `state` review/idle, `choices` нет, команда та же на той же клавише, одна панель с заголовком сессии, поле ввода есть и **пустое**. Меток (`marks`) не проверять.
- Неясная отправка: команда дошла, если поле (без пробелов) начинается с её текста (без пробелов).
- Версия кадра меняется при смене списка команд.
- Фон клавиши команды не совпадает ни с ответом, ни с Enter, ни с фонами слотов; надпись — `label`.
- Фонового опроса не добавлять (бюджет опроса в AGENTS.md): список берётся из конфига в памяти на том же чтении, что `choices`.

## Review Focus

- `text` с `\r`, `\n`, ESC или другим управляющим символом в конфиге: вставка `\x1b[201~\r` отправила бы ввод. Такой элемент отбрасывается при разборе (Task 1).
- Сессия в `idle` после ответов, а `choices` ещё лежат в state.json (ждёт Enter или Enter уже нажат, а хук не переписал state): команд нет (Task 3).
- Пока нажатие команды печатается, хук записал `choices` или `active`: проверка перед печатью отказывает (Task 3).
- Длинная надпись (`compact`, `worklog`): кегль ужимается, текст не вылезает за 112 px (Task 2).
- Старый плагин (4 клавиши) с кадром на 5: кадр принимается, пятая клавиша просто не рисуется — проверено чтением `parseFrame` плагина, описано в отчёте; тестов на стороне менеджера нет.

---

### Task 1: Разбор конфига и список команд сессии

**Files:**
- Modify: `src/claude-wt/project-helpers.js` (рядом с `normalizeBadges`)
- Modify: `src/claude-wt/daemon-helpers.js` (`CLAUDE_WT_DEFAULTS`, `mergeClaudeWtConfig`)
- Modify: `src/claude-wt/view.js` (`claudeWtWindowChoices`)
- Test: `src/claude-wt/project-helpers.test.js`, `src/claude-wt/daemon-helpers.test.js`

**Interfaces:**
- Produces: `normalizeCommands(raw: unknown): {label: string, text: string}[]`; `dockCommandsFor(owner: string, cfg: {projects, dockCommands}): {label, text}[]` (не обрезан до пяти); `cfg.dockCommands` (умолчание `[]`), `projects[i].commands` (только если непустой); `claudeWtWindowChoices` → `{ sessionId, title, state, choices, cwd, projectCwd, commands }`.

- [ ] **Step 1: тесты**
  - `normalizeCommands`: не массив → `[]`; отбрасываются не объект, пустые после trim `label`/`text`, нестроки, `text`/`label` с `\r`, `\n`, `\x1b`, `\x7f`; `{label: ' log ', text: ' /worklog '}` → `{label: 'log', text: '/worklog'}`.
  - `normalizeProjects`: `commands` с мусором чистится; `commands: []` и сплошной мусор → ключа нет.
  - `mergeClaudeWtConfig({dockCommands: [...]})` чистит список; без ключа `dockCommands` равен `[]`.
  - `dockCommandsFor('/home', cfg)` при проекте home `[log, close]` и общих `[brs, head, compact]` → `log close brs head compact`; проект без `commands` → общие; чужой cwd (подкаталог) → общие; дубль по `text` в проекте и общих → первое вхождение (надпись проекта).
- [ ] **Step 2:** `npx vitest run src/claude-wt/project-helpers.test.js src/claude-wt/daemon-helpers.test.js` — FAIL.
- [ ] **Step 3:** реализовать; `claudeWtWindowChoices` берёт `cwd`/`projectCwd` из `found` и `commands: dockCommandsFor(found.projectCwd || found.cwd, cfg)`.
- [ ] **Step 4:** те же тесты — PASS.
- [ ] **Step 5:** commit `feat(dock): разбор dockCommands и projects[].commands`.

### Task 2: Картинка клавиши команды

**Files:**
- Modify: `src/claude-wt/dock/render-answers.js`
- Test: `src/claude-wt/dock/render-answers.test.js`

**Interfaces:**
- Produces: `answerSvg(label, 'command')` — свой фон в `BG.command`, текст `label`.

- [ ] **Step 1: тесты:** фон команды не равен фону ответа, Enter и ни одного слота; `compact`, `worklog`, `head` влезают в 112 px (`textW(label, size) <= 112`); надпись длиннее, чем влезает при минимальном кегле, обрезается с `…` и всё равно влезает; у команды есть `<text`.
- [ ] **Step 2:** FAIL.
- [ ] **Step 3:** у команды минимальный кегль 20 (у ответа остаётся 36); не влезла и на 20 — отрезать буквы с конца и добавить `…`.
- [ ] **Step 4:** PASS. **Step 5:** commit `feat(dock): клавиша команды`.

### Task 3: Шаг «команды» в answers.js и пятая клавиша

**Files:**
- Modify: `src/claude-wt/dock/answers.js`
- Test: `src/claude-wt/dock/answers.test.js`

**Interfaces:**
- Consumes: `found.commands` из Task 1, `answerSvg(label, 'command')` из Task 2.
- Produces: `answers.count === 5`; `look()` ставит в вид `mode: 'commands'`, когда показаны команды.

- [ ] **Step 1: тесты** (фикстура сессии получает `commands`):
  - review и idle без `choices` → надписи первых пяти команд; шестая не видна; пустой список → пять пустых.
  - нет команд: `active`, `question`, есть `choices` (шаг вопроса), шаг Enter после ответов, шаг после Enter (state ещё review с `choices`).
  - смена списка команд меняет версию кадра.
  - нажатие: `send(pid, 0, '/worklog\n', {paste: true})`, результат `sent`.
  - отказы, `send` не вызван: поле не пустое (`поле ввода не пустое`); на экране нет поля (диалог разрешения); перед печатью стал `active`; появились `choices`; список изменился и на клавише другая команда; активно другое окно; в окне другая сессия; панель с чужим заголовком.
  - меток на экране нет — команда всё равно печатается.
  - неясная отправка: поле начинается с `/worklog` → `sent`; поле пустое → `unclear`.
  - вторая команда, пока первая печатается (первый `send` ещё не закончился), не печатается: ровно один `send`; команда, нажатая меньше чем через `COMMAND_SETTLE_MS` (2 с) после подтверждённой команды этой сессии (`COMMAND_SETTLE_MS` = 2000), — отказ, даже если поле ещё пустое на экране.
  - бледная подсказка в поле (`ESC[0;2m…`) — поле пустое, команда уходит; тот же текст не бледным — отказ.
  - вопрос из пяти вариантов показывает `1e` на пятой клавише; Enter после ответа на пятой клавише стоит на пятой.
- [ ] **Step 2:** `npx vitest run src/claude-wt/dock/answers.test.js` — FAIL.
- [ ] **Step 3:** реализовать:
  - `KEYS = [1, 2, 3, 4, 5]`, `PAUSE_MS.command = 500` (двойное нажатие не печатает дважды).
  - `canCommand(found)`: `state` review/idle, `choices` нет, `commands` непустой. `commandActions(commands)` — первые пять в действия `command`.
  - `isStepCurrent`: у вида `mode: 'commands'` шаг не сверяется; с непустой очередью — только `sameAnswer`.
  - `checkSession` для команды: вместо `canAnswer` — `canCommand` (`агент не ждёт команды`), вместо шага — та же команда на клавише (`список команд изменился`), `marks` нет.
  - `checkScreen` для команды: поле есть и пустое, меток не проверять.
  - `arrived` для команды: `squash(box).startsWith(squash(text))`.
  - `advance` для команды ни память шагов, ни серию ответов не трогает, а запоминает `lastCommand = {sessionId, at}`.
  - нажатие команды при непустой очереди — 409 (`send-text` кончается раньше, чем терминал покажет текст, и вторая команда увидела бы пустое поле); в `type` отказ `команда только что вставлена`, если `lastCommand` этой сессии моложе `COMMAND_SETTLE_MS` (2000 мс: пауза команды 500 мс короче, чем терминал может показывать вставку).
  - в логе нажатия команды — «команда», а не «ответ».
- [ ] **Step 4:** весь `npx vitest run` — PASS (старые тесты вопросов, Enter и пустых клавиш зелёные; где тест считал четыре клавиши — пять).
- [ ] **Step 5:** commit `feat(dock): команды на клавишах ответов, пятая клавиша`.

### Task 4: Пример конфига и доки

**Files:**
- Modify: `config.example.yaml` (блок `claudeWt`: `dockCommands`, `commands` у примера проекта), `AGENTS.md` (раздел «Кнопки ответов»: пять клавиш, шаг команд, маршруты `1–5`), `README.md`, если там есть описание кнопок ответов.

- [ ] **Step 1:** `dockCommands`: brs `/brainstorming`, head `/head-session auto coord`, compact `/compact`; у примера проекта `commands`: log `/worklog`, close `/close-task`.
- [ ] **Step 2:** `node -e` разбирает `config.example.yaml` пакетом `yaml` и `mergeClaudeWtConfig` даёт 3 общие и 2 проектные команды.
- [ ] **Step 3:** commit `docs(dock): команды в примере конфига и AGENTS.md`.

### Task 5: Деплой на Windows (в этапе 1 не выполняется — ждёт ока Стаса, выкатывает coord)

Порядок: менеджер → плагин → профиль. Менеджер и плагин совместимы в любом порядке: старый плагин не рисует ключ 5, новый (streamdock-http-button PR #9) требует ключи 1–4, а пятый без кадра оставляет пустым. Жёстко одно: профиль OpenDeck (key 5 на позицию 4) правится только после выкатки нового плагина, иначе старый прочитает key 5 как key 1.

Что выкатывается: только node-часть windows11-manager (`src/claude-wt/`, `src/claude-wt/dock/`) — Rust не менялся.
- `BRANCH=feat/dock-commands ./data/scripts/deploy-pc.sh --no-build` (nb.popstas.pro), потом мерж PR, потом на nb `git checkout master && git pull --ff-only` в `C:\projects\js\windows11-manager`.
- Живой конфиг nb `%APPDATA%\windows-mqtt\windows11-manager.config.yaml`: scp, бэкап `.bak-<дата>-dock-commands`, `claudeWt.dockCommands` (brs, head, compact) и `commands` (log, close) у home и ExpertizeMe, проверка разбора `node -e`, заливка, `cmp`. Перечитывается по mtime.
- Плагин streamdock-http-button с `ANSWER_KEYS` 1–5 и профиль OpenDeck — отдельный исполнитель.

Чем проверить, что доехало:
- `git -C C:\projects\js\windows11-manager log -1` на nb = голова ветки; один `node src/index.js mqtt` с ppid трея.
- `curl -s http://127.0.0.1:9722/claude-wt/answers` на nb (через ssh) → `keys` с `key` 1–5.
- Активное окно — сессия home в review без вопросов: на доске `log close brs head compact`. Нажатие `log` вставляет `/worklog` и перевод строки, ввод не уходит. В логе трея `streamdock: команда … отправлено`. Проверяет Стас руками (синтетического ввода на nb нет).
- Старый плагин до своей выкатки: 4 клавиши как раньше, `compact` на пятой не виден.

### Task 6: Доводка — вставка в непустое поле и серии команд (решение Стаса 03.12)

**Files:** `src/claude-wt/dock/answers.js`, `src/claude-wt/dock/answers.test.js`, спека, `AGENTS.md`.

- [ ] Тесты: непустое поле → вставка; серия `1, 2, 3` через 50 мс → три `send` по порядку, все `sent`; другая клавиша через 1 мс → 200; та же клавиша через 499 мс → 409 и один `send`, через 500 мс → 200; `arrived`: поле заканчивается командой → `sent`, команда не в конце или поле пустое → `unclear`; анти-цели (чужое окно, нет поля, `active`, `question`, `choices`, после Enter) — без `send`.
- [ ] `checkScreen` для команды: только `box !== null`. Убрать `COMMAND_SETTLE_MS` и `lastCommand`. `isStepCurrent` для команд: `!last || sameAnswer(last, view)`. `PAUSE_MS.command = 0`, в `press` — `COMMAND_REPEAT_MS = 500` по `{sessionId, key, at}` последнего принятого нажатия команды. `arrived` для команды — `endsWithText`, как у ответа.
- [ ] Весь `npx vitest run` и `npx eslint src/` чисты; commit.
