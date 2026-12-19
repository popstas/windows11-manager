# Таблица агентов (claude / codex / agy) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Все развилки по агенту (claude/codex/agy) в `src/` читают одну таблицу `src/claude-wt/vendors.js`, а тесты не дают забыть агента в новой функции.

**Architecture:** Чистый модуль-реестр `vendors.js` хранит запись на каждого агента и запись для неизвестного; `vendorOf(raw)` превращает значение `vendor` с провода в запись. Разбор поля ввода уходит в новый `vendor-screen.js` (диспетчер по записи), чтобы не было цикла импорта `wezterm-screen.js` ↔ `vendors.js`. Остальные места меняют сравнения строк на поля записи; маршруты, команды и пункт меню «агент» выводятся из записей с `openNew`.

**Tech Stack:** Node.js ESM, vitest, eslint.

**Spec:** `docs/superpowers/specs/2026-12-19-agent-vendor-table-design.md` — прочитать целиком перед Task 1.

## Global Constraints

- Ветка `agent-vendor-table` (уже создана от `origin/master`). PR не открывать.
- Каждая задача — отдельный коммит; после каждой `npx vitest run` и `npx eslint src/` зелёные. Известный пропуск: `src/claude-wt/bell-lua.test.js` (15 тестов без `lua`) — не трогать.
- Провод ccfzf ↔ менеджер не меняется: `vendor` = `'codex'` | `'agy'`, у Claude пусто или поля нет; `progress.source` = `'codex-choices'` | `'agy'`; http `/claude-wt/<id>-new` → команда `claude-<id>-new`, тело `{cwd, cursor?, noAutoplace?}`; флаги `ccfzf --codex-new '{cwd}'`, `ccfzf --agy-new '{cwd}'`.
- Поведение claude/codex/agy не меняется, кроме трёх мест из спеки: пункт «агент» со вторым уровнем в меню «ещё…» доски; неизвестный vendor больше не Claude; подпись agy в текстах отказов — `Antigravity`.
- Модули `*-helpers.js` и `vendors.js` не тянут `node-window-manager` и I/O.
- Комментарии в коде — по-русски, как в соседнем коде. Сообщения коммитов — conventional, `refactor(claude-wt): …` / `feat(dock): …`.
- Вне `vendors.js`, тестов и `fixtures/` в коде (не в комментариях) не остаётся строковых литералов `'codex'`, `'agy'`, `'codex-choices'` (Task 10 закрепляет тестом).

## Review Focus

1. Хук agy без `source` (`{vendor: 'agy', source: undefined}`) — ход несогласован, ввод запрещён (тест `progress-helpers.test.js:519` остаётся) — Task 3.
2. Сессия неизвестного агента `vendor: 'zzz'`: карточка на доске есть (состояние из дампа), ответы и печать — отказ «агент zzz не поддерживается»; в HA без префикса — Task 4, Task 5, Task 6.
3. `vendor: ''` и отсутствие поля — одинаково Claude везде (ввод, контекст из дампа, HA) — Task 1, Task 5.
4. Меню доски: у codex-сессии во втором уровне только agy, у Claude — codex и agy; каталог Windows или с `;` — клавиша «agent» пустая — Task 9.
5. Четвёртая запись с `openNew` сама получает маршрут, MQTT-команду и пункт меню без правки других файлов — Task 8 (контракт-тест).

---

### Task 1: Реестр `vendors.js` и контракт-тест

**Files:**
- Create: `src/claude-wt/vendors.js`
- Create: `src/claude-wt/vendors.test.js`
- Modify: `src/claude-wt/wezterm-screen.js` (только строка `export {…}` в конце: добавить `claudeInputBox, codexInputBox, agyInputBox`)

**Interfaces:**
- Produces (все из `src/claude-wt/vendors.js`):
  - `RECORD_KEYS: string[]` = `['id','name','haPrefix','turnSource','strict','inputBox','validTurn','guardTurnId','dialog','openNew','dumpMerge']`
  - `VENDORS: Readonly<Record<'claude'|'codex'|'agy', VendorRecord>>` (порядок ключей: claude, codex, agy)
  - `UNKNOWN: VendorRecord` (шаблон, `id: 'unknown'`)
  - `vendorOf(raw: unknown) => VendorRecord` — `''`/`undefined`/`null` → `VENDORS.claude`; ключ `VENDORS` → запись; иначе `{...UNKNOWN, id: String(raw), name: String(raw)}`
  - `recordForSource(source: unknown) => VendorRecord | null` — запись с `turnSource === source`
  - `isTurnSource(source) => boolean`
  - `isStrictVendor(vendor) => boolean` = `vendorOf(vendor).strict`
  - `guardTurnIdOf(found) => string | null` = `vendorOf(found?.vendor).guardTurnId?.(found) ?? null`
  - `openNewVendors() => VendorRecord[]` — записи `VENDORS` с `openNew !== null`
  - `newCommandName(rec) => string` = `` `claude-${rec.id}-new` ``; `newRoute(rec) => string` = `` `/claude-wt/${rec.id}-new` ``
  - `VendorRecord.inputBox: ((screen: string) => {text: string|null, visibleText: string, output?: string} | null) | null`
  - `VendorRecord.openNew: {launchKey: string, ccfzfFlag: string} | null`
  - `VendorRecord.dumpMerge: 'context' | 'rollout' | 'state'`

Значения записей — таблица «Записи» спеки, с поправками: `unknown.validTurn` и `claude.validTurn` — `() => true`; `unknown.dumpMerge` — `'state'`; `unknown.strict` — `true`; `unknown.inputBox`, `guardTurnId`, `openNew`, `haPrefix`, `turnSource` — `null`; `unknown.dialog` — `false`. `claude.inputBox` — обёртка: `claudeInputBox(s)` вернул `null` → `null`, иначе `{text: t, visibleText: t}`. `codex.inputBox = codexInputBox`, `agy.inputBox = agyInputBox` (импорт из `./wezterm-screen.js`). `guardTurnId`: codex `(a) => a?.turnId`, agy `(a) => a?.turnId || \`idle:${a?.turnAt || 0}\``, claude `null`. `validTurn`: codex — `typeof p.turnId === 'string' && Boolean(p.turnId) && (!p.choices || p.choices.id === p.turnId)`; agy — `!p.choices || (typeof p.turnId === 'string' && Boolean(p.turnId) && p.choices.id === p.turnId)`. `openNew`: codex `{launchKey: 'launchCodex', ccfzfFlag: '--codex-new'}`, agy `{launchKey: 'launchAgy', ccfzfFlag: '--agy-new'}`. Записи заморозить (`Object.freeze`).

- [ ] **Step 1: Write the failing test** `src/claude-wt/vendors.test.js`:
  - `it('у каждой записи есть каждое поле, пропусков нет')`: для `[...Object.values(VENDORS), UNKNOWN, vendorOf('zzz')]` и каждого `k` из `RECORD_KEYS` — `expect(k in rec).toBe(true)` и `expect(rec[k]).not.toBe(undefined)`; лишних ключей нет: `Object.keys(rec).sort()` равно `[...RECORD_KEYS].sort()`.
  - `it('turnSource и haPrefix не повторяются')`: непустые значения по `VENDORS` уникальны.
  - `it('vendorOf: пусто → claude, известный → запись, чужой → unknown с его id')`: `vendorOf('').id === 'claude'`, `vendorOf(undefined).id === 'claude'`, `vendorOf(null).id === 'claude'`, `vendorOf('codex') === VENDORS.codex`, `vendorOf('zzz')` → `{id: 'zzz', name: 'zzz', inputBox: null, strict: true, dialog: false, openNew: null}` (через `toMatchObject`).
  - `it('имена для людей')`: `name` = `'Claude'`, `'Codex'`, `'Antigravity'`.
  - `it('guardTurnIdOf: agy без turnId — idle:<turnAt>, codex — turnId, claude и unknown — null')`.
  - `it('openNewVendors, маршрут и команда')`: `openNewVendors().map(r => r.id)` = `['codex', 'agy']`; `newRoute(VENDORS.agy) === '/claude-wt/agy-new'`; `newCommandName(VENDORS.codex) === 'claude-codex-new'`.

- [ ] **Step 2: Run test to verify it fails**
Run: `npx vitest run src/claude-wt/vendors.test.js` — Expected: FAIL (модуля нет).

- [ ] **Step 3: Implement** `src/claude-wt/vendors.js` по Interfaces; добавить три имени в `export {…}` `wezterm-screen.js`. Шапка модуля — комментарий: зачем таблица, `id` = `vendor` ccfzf, что `null` = «не поддерживает», что зеркальные таблицы есть в ccfzf-picker (`frontend-src/agents.js`) и ccfzf.

- [ ] **Step 4: Run** `npx vitest run src/claude-wt/vendors.test.js` — PASS; `npx vitest run` и `npx eslint src/` — зелёные.

- [ ] **Step 5: Commit**
```bash
git add src/claude-wt/vendors.js src/claude-wt/vendors.test.js src/claude-wt/wezterm-screen.js
git commit -m "refactor(claude-wt): таблица агентов vendors.js с контракт-тестом"
```

---

### Task 2: Поле ввода по записи — `vendor-screen.js`

**Files:**
- Create: `src/claude-wt/vendor-screen.js`
- Modify: `src/claude-wt/wezterm-screen.js:102-125` (`inputBoxState`, `inputBox`), `:282-302` (`sameInput`, `hasMark`) — удалить, убрать из `export`
- Modify: `src/claude-wt/dock/answers.js:114`, `src/claude-wt/dock/session-answers.js:68` — импорт `inputBox, inputBoxState, sameInput, hasMark` из `'../vendor-screen.js'`
- Modify: `src/claude-wt/wezterm-screen.test.js:3` — те же четыре имени импортировать из `./vendor-screen.js`

**Interfaces:**
- Consumes: `vendorOf` (Task 1); `plainScreen` из `wezterm-screen.js`.
- Produces (сигнатуры прежние, `vendor` — значение с провода, по умолчанию `'claude'`):
  - `inputBoxState(screen, vendor = 'claude') => {text, visibleText} | null` = `vendorOf(vendor).inputBox?.(screen)` → `{text, visibleText}` или `null`
  - `inputBox(screen, vendor = 'claude') => string | null`
  - `sameInput(box, text, vendor = 'claude') => boolean` — строгий агент: `box === String(text).trim()`, иначе сравнение без пробельных символов (как сейчас)
  - `hasMark(rawScreen, marks, vendor = 'claude') => boolean` — видимый текст: `rec.strict ? rec.inputBox?.(rawScreen)?.output ?? '' : plainScreen(rawScreen)`, дальше как сейчас

Комментарии над функциями перенести вместе с ними; в шапке `wezterm-screen.js` строку про копию `inputBox` из `ccfzf/cli/lib/type.mjs` поправить: копия теперь — `claudeInputBox`, диспетчер — `vendor-screen.js`.

- [ ] **Step 1: Write the failing test** — в `wezterm-screen.test.js` после смены импорта добавить `it('неизвестный агент: поля нет, меток не видно, сравнение строгое')`: `inputBoxState(<любой экран Claude из соседних тестов>, 'zzz')` → `null`; `hasMark(<тот же экран>, ['a'], 'zzz')` → `false`; `sameInput('a b', 'a  b', 'zzz')` → `false`.
- [ ] **Step 2: Run** `npx vitest run src/claude-wt/wezterm-screen.test.js` — FAIL (нет `vendor-screen.js`).
- [ ] **Step 3: Implement** по Interfaces.
- [ ] **Step 4: Run** `npx vitest run` и `npx eslint src/` — зелёные (тесты codex/agy/claude в `wezterm-screen.test.js`, `dock/*.test.js` проходят без правок).
- [ ] **Step 5: Commit** `refactor(claude-wt): поле ввода агента выбирается по таблице (vendor-screen.js)`

---

### Task 3: Ход и источник хода по записи

**Files:**
- Modify: `src/claude-wt/progress-helpers.js:86-116` — удалить `TURN_SOURCES`, `isStrictVendor`, `validCodexTurn`; `validVendorTurn` и `canAnswer` через реестр; убрать `isStrictVendor` из `export`
- Modify: `src/claude-wt/asked.js:87-91` — `TURN_SOURCES.includes(x)` → `isTurnSource(x)` (и в `:50`)
- Modify: `src/claude-wt/view.js:277`, `src/claude-wt/dock/session-answers.js:272` — `source === 'codex-choices' || source === 'agy'` → `isTurnSource(source)`
- Modify: `src/claude-wt/dock/answers.js:112`, `src/claude-wt/dock/session-answers.js:65` — `isStrictVendor` импортировать из `'../vendors.js'`
- Test: `src/claude-wt/progress-helpers.test.js`

**Interfaces:**
- Consumes: `vendorOf`, `recordForSource`, `isTurnSource`, `isStrictVendor` (Task 1).
- Produces: `validVendorTurn(progress) => boolean` (экспорт `progress-helpers.js`, прежнее имя) по алгоритму раздела «Проверка хода» спеки:
  1. `rec = vendorOf(progress?.vendor)`, `src = recordForSource(progress?.source)`;
  2. `src && src !== rec` → `false` (сравнивать по `id`: `vendorOf('zzz')` — новый объект);
  3. `rec.turnSource !== null && progress?.source !== rec.turnSource` → `false`;
  4. иначе `rec.validTurn(progress ?? {})`.
- `canAnswer`: `TURN_SOURCES.includes(progress.source)` → `isTurnSource(progress.source)`.

- [ ] **Step 1: Write the failing test** — в `describe` с `validVendorTurn` (`progress-helpers.test.js:514`) добавить случаи: `validVendorTurn({vendor: 'zzz', source: undefined})` → `true`; `validVendorTurn({vendor: 'zzz', source: 'agy', turnId: 't1'})` → `false`; `validVendorTurn({vendor: undefined, source: 'codex-choices', turnId: 'c1'})` → `false`; `validVendorTurn({vendor: '', source: undefined})` → `true`. Существующие строки `:515-523` не менять.
- [ ] **Step 2: Run** `npx vitest run src/claude-wt/progress-helpers.test.js` — FAIL на `'zzz'` (сейчас незнакомый vendor не проверяется).
- [ ] **Step 3: Implement** по Interfaces.
- [ ] **Step 4: Run** `npx vitest run` и `npx eslint src/` — зелёные.
- [ ] **Step 5: Commit** `refactor(claude-wt): проверка хода и источники хода из таблицы агентов`

---

### Task 4: Ответы доски и пикера — ключ сторожа, подписи, диалог, неизвестный агент

**Files:**
- Modify: `src/claude-wt/dock/answers.js:334` (удалить `guardTurnId`, вызовы → `guardTurnIdOf`), `:813`, `:815`, `:823`, `:829-830`, `:956`, `:1122` и прочие `found.vendor ?? 'claude'` / `target.vendor ?? 'claude'`
- Modify: `src/claude-wt/dock/session-answers.js:266` (удалить `guardTurnId` → `guardTurnIdOf`), `:269-277`, `:425`, `:626`, `:694`, `:725`
- Test: `src/claude-wt/dock/session-answers.test.js`, `src/claude-wt/dock/answers.test.js`

**Interfaces:**
- Consumes: `vendorOf`, `guardTurnIdOf`, `isStrictVendor` (Task 1).
- Правила:
  - подпись агента в текстах → `vendorOf(v).name`: «данные хода ${name} не согласованы», «адресат кадра ${name} сменился», «поле ${name} не проверяется или вставка свёрнута», `label` в `verifyVendorInput`;
  - отказ диалога: `!rec.dialog` → «диалог ${rec.name} не поддерживается» (одна проверка вместо двух; для claude `dialog: true` — ветка Claude как сейчас);
  - неизвестный агент: первой проверкой в `askOf` (`session-answers.js`) и в проверке нажатия `answers.js` (рядом с `:813`) — `!vendorOf(found.vendor).inputBox` → отказ «агент ${rec.name} не поддерживается»;
  - `x.vendor ?? 'claude'` → `vendorOf(x.vendor).id` (сравнение «агент в окне сменился» — по `id`).

- [ ] **Step 1: Write the failing tests**
  - `session-answers.test.js`: поправить ожидание `:320` — `'agy'` → `'Antigravity'` в тексте отказа; добавить `it('неизвестный агент: отказ «агент zzz не поддерживается», в окно ничего не печатается')` — сессия как в соседних agy-тестах, но `vendor: 'zzz'`, `source: undefined`.
  - `answers.test.js`: `it('неизвестный агент на доске: нажатие ответа — refused «агент zzz не поддерживается»')` по образцу соседних codex-тестов (`codexSetup`), `vendor: 'zzz'`.
  - Прогнать `grep -rn "agy не\|кадра agy\|поле agy\|хода agy" src --include=*.test.js` и заменить `agy` на `Antigravity` в найденных ожиданиях.
- [ ] **Step 2: Run** `npx vitest run src/claude-wt/dock` — FAIL на новых и исправленных ожиданиях.
- [ ] **Step 3: Implement** по правилам.
- [ ] **Step 4: Run** `npx vitest run` и `npx eslint src/` — зелёные.
- [ ] **Step 5: Commit** `refactor(dock): ответы читают подпись, диалог и ключ сторожа из таблицы агентов`

---

### Task 5: Дамп ccfzf — индексы агентов и слияние с rollout

**Files:**
- Modify: `src/claude-wt/sessions-helpers.js:303-349` — удалить `VENDORS`; `indexVendors`: строка берётся, если `vendorOf(s.vendor).dumpMerge !== 'context'` (в `out` класть исходное `s.vendor`); `indexContexts`: строка берётся, если `vendorOf(s.vendor).dumpMerge === 'context'`
- Modify: `src/claude-wt/progress-helpers.js:273` — `hook.source === 'codex-choices' && vendors[id].vendor === 'codex'` → `const rec = vendorOf(vendors[id].vendor); rec.dumpMerge === 'rollout' && hook.source === rec.turnSource`
- Test: `src/claude-wt/sessions-helpers.test.js`, `src/claude-wt/progress-helpers.test.js`

**Interfaces:**
- Consumes: `vendorOf` (Task 1). Имена `indexVendors`, `indexContexts`, `codexChildIds`, `withVendorAgents` не меняются (переименование `codexChildIds` вне объёма).

- [ ] **Step 1: Write the failing test** — в `sessions-helpers.test.js`: `it('строка неизвестного агента попадает в vendors, не в contexts')`: дамп с `{id: 'z1', vendor: 'zzz', agent: {state: 'idle'}, mtime: 5}`, `{id: 'c1', vendor: '', agent: {contextPct: 40}}`; `indexVendors(d)` содержит `z1` с `vendor: 'zzz'` и не содержит `c1`; `indexContexts(d)` содержит `c1` и не содержит `z1`.
- [ ] **Step 2: Run** `npx vitest run src/claude-wt/sessions-helpers.test.js` — FAIL (`z1` сейчас отбрасывается).
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npx vitest run` и `npx eslint src/` — зелёные.
- [ ] **Step 5: Commit** `refactor(claude-wt): дамп ccfzf разбирается по таблице агентов, неизвестный агент не считается Claude`

---

### Task 6: Префикс HA из записи

**Files:**
- Modify: `src/claude-wt/ha/entities.js:38-46,59,221` — удалить `VENDOR_LABEL` (и из `export`; его импорты в тестах заменить на `VENDORS.<id>.haPrefix`); `const label = vendorOf(slot.vendor).haPrefix ?? ''`
- Test: `src/claude-wt/ha/entities.test.js`

- [ ] **Step 1: Write the failing test** — `it('неизвестный агент — без префикса, claude — без префикса')`: `slotText({status: 'idle', title: 'x', vendor: 'zzz'})` и с `vendor: 'claude'` дают строку без `cx:`/`ag:`; существующие тесты `cx:`/`ag:` остаются. (Если тест проходит сразу — это ожидаемо, шаг 2 пропустить: правка чисто структурная.)
- [ ] **Step 2: Run** `npx vitest run src/claude-wt/ha/entities.test.js`.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npx vitest run` и `npx eslint src/` — зелёные.
- [ ] **Step 5: Commit** `refactor(ha): префикс агента на панели из таблицы агентов`

---

### Task 7: Открытие нового агента в каталоге — одна функция

**Files:**
- Modify: `src/claude-wt/project-helpers.js:506-541,633` — `codexLaunch`, `agyLaunch` → `agentLaunch(cfg, id)`; экспорт
- Modify: `src/claude-wt/project.js:15,365-402,604` — `openCodexInDir`, `openAgyInDir` → `openAgentInDir(id, opts, deps)`; экспорт
- Modify: `src/commands/claude-commands.js:659,690` — `winMan.openCodexInDir(opts)` → `winMan.openAgentInDir('codex', opts)`, `winMan.openAgyInDir(opts)` → `winMan.openAgentInDir('agy', opts)` (временно; Task 8 уберёт литералы)
- Modify: `src/claude-wt/dock/menu-open.js:58` — `winMan.openAgentInDir('codex', { cwd: item.target })` (временно; Task 9 заменит)
- Modify: `src/claude-wt/daemon-helpers.js:54-59` — в комментариях `codexLaunch`/`agyLaunch` → `agentLaunch`
- Test: `src/claude-wt/project-helpers.test.js:4,494-514`, `src/claude-wt/project.test.js:2,550-640`, `src/commands/claude-commands.test.js:24-25` и все `openCodexInDir`/`openAgyInDir` в нём, `src/claude-wt/dock/menu.test.js:120-125`

**Interfaces:**
- Consumes: `vendorOf` (Task 1), существующие `deriveLaunch`, `SESSION_RESUME`, `openInDir`.
- Produces:
  - `agentLaunch(cfg, id) => {args: string[], command?: string} | null` — `vendorOf(id).openNew` нет → `null`; иначе `deriveLaunch(cfg, openNew.launchKey, 'launch', SESSION_RESUME, \`ccfzf ${openNew.ccfzfFlag} '{cwd}'\`)`
  - `openAgentInDir(id, {cwd, terminal, cursor = null} = {}, deps = {}) => Promise<{ok, action?, reason?}>` — нет `openNew` → `{ok: false, reason: \`агент ${id} не открывается в каталоге\`}`; иначе `openInDir({cwd, terminal, cursor, action: \`${rec.id}-new\`, ownBlock: openNew.launchKey, planOf: (cfg) => agentLaunch(cfg, rec.id), missing: \`claudeWt.launch has no \\\`ccfzf --session {id}\\\` to derive ${rec.id}-new from; set claudeWt.${openNew.launchKey}\`}, deps)`
  - `winMan.openAgentInDir` доступен через `src/lib/index.js` (`export *` из `project.js`) — отдельной правки не нужно.

Старые имена не оставлять: внешних вызовов нет (Tauri и ccfzf зовут http-маршрут, не функции).

- [ ] **Step 1: Write the failing tests** — переписать тесты на новые имена: `describe('agentLaunch')` — прежние ожидания `codexLaunch` с `agentLaunch(cfg, 'codex')`, плюс `agentLaunch(cfg, 'agy')` даёт `--agy-new`, `agentLaunch(cfg, 'claude')` и `agentLaunch(cfg, 'zzz')` → `null`; `describe('openAgentInDir')` — прежние тесты `openCodexInDir`/`openAgyInDir` с `openAgentInDir('codex', …)`/`openAgentInDir('agy', …)`, плюс `openAgentInDir('zzz', {cwd: '/p/x'})` → `{ok: false, reason: 'агент zzz не открывается в каталоге'}` без запуска процесса. В `claude-commands.test.js` мок `openAgentInDir: vi.fn(async (id) => ({ ok: true, action: \`${id}-new\` }))`, ожидания `toHaveBeenCalledWith('codex', {cwd: …})`.
- [ ] **Step 2: Run** `npx vitest run src/claude-wt/project-helpers.test.js src/claude-wt/project.test.js src/commands/claude-commands.test.js` — FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npx vitest run` и `npx eslint src/` — зелёные.
- [ ] **Step 5: Commit** `refactor(claude-wt): openAgentInDir и agentLaunch вместо пар codex/agy`

---

### Task 8: Команды и маршруты `*-new` из таблицы

**Files:**
- Modify: `src/commands/claude-commands.js:631-698` — две копии → одна фабрика внутри `claudeCommands`
- Modify: `src/commands/build.js:174-177` — строки команд → вывод из реестра
- Modify: `src/http-server.js:36-37` — строки маршрутов → вывод из реестра
- Test: `src/commands/claude-commands.test.js`, `src/commands/build.test.js:168-180`, `src/http-server.test.js:29-30`, `src/mqtt/client.test.js:30-31` (последние два — без правок, должны пройти)

**Interfaces:**
- Consumes: `openNewVendors`, `newCommandName`, `newRoute` (Task 1); `winMan.openAgentInDir` (Task 7).
- Produces:
  - в `claude-commands.js` функция `openNewCommand(id) => async (payload) => {action} | {httpStatus, error}` — тело как у нынешнего `claude-codex-new`, с `id` вместо `codex` во всех строках журнала/уведомления (`claude-wt ${id}-new: …`), ключ сторожа `` `${id}-new:${dir}` ``, текст отказа по умолчанию `` `не удалось открыть ${id}` ``, вызов `winMan.openAgentInDir(id, opts)`. JSDoc нынешнего `claude-codex-new` перенести на фабрику, упоминания codex обобщить. В возвращаемый объект команд: `...Object.fromEntries(openNewVendors().map((r) => [newCommandName(r), openNewCommand(r.id)]))`.
  - `build.js`: вместо двух строк `...Object.fromEntries(openNewVendors().map((r) => [newCommandName(r), claude[newCommandName(r)]]))` с комментарием «Открыть нового агента в каталоге из пикера: http /claude-wt/<id>-new, MQTT <base>/claude-<id>-new».
  - `http-server.js` `ROUTES`: вместо двух строк `...Object.fromEntries(openNewVendors().map((r) => [newRoute(r), newCommandName(r)]))`.

- [ ] **Step 1: Write the failing test** — в `build.test.js` рядом с `:179`: `it('у каждого агента с openNew есть команда и маршрут')` — для каждого `r` из `openNewVendors()`: `routeToCommand(newRoute(r)) === newCommandName(r)` и в карте `full()` (хелпер соседнего теста `'каждая команда из ROUTES…'`) есть функция `newCommandName(r)`.
- [ ] **Step 2: Run** `npx vitest run src/commands/build.test.js` — тест проходит уже сейчас (строки есть руками); это сторож на будущее, шаг 2 — убедиться, что он запускается.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npx vitest run` и `npx eslint src/` — зелёные; `describe('claude-codex-new')` и `describe('claude-agy-new')` в `claude-commands.test.js` проходят.
- [ ] **Step 5: Commit** `refactor(commands): команды и маршруты открытия агента выводятся из таблицы`

---

### Task 9: Клавиша «agent» со вторым уровнем в меню «ещё…» доски

**Files:**
- Modify: `src/claude-wt/dock/menu.js:16,73-105` — `MENU_IDS` и `menuItems`; новая `agentMenuItems`
- Modify: `src/claude-wt/dock/menu-open.js:53-60` — опенер `'open-agent'` вместо `codex`
- Modify: `src/claude-wt/dock/answers.js:121,707-717` (`pressMenu`) — нажатие `agent` открывает второй уровень
- Test: `src/claude-wt/dock/menu.test.js`, `src/claude-wt/dock/answers-menu.test.js`

**Interfaces:**
- Consumes: `vendorOf`, `openNewVendors` (Task 1); `winMan.openAgentInDir` (Task 7); существующие `remoteCwd`, `setMenu`, `frame`, `log`.
- Produces:
  - `MENU_IDS = ['terminal', 'zed', 'explorer', 'agent', 'pr']`
  - `agentMenuItems(session) => Array<{id: 'open-agent', vendor: string, label: string, target: string} | null>` длины `MENU_IDS.length`: каталог pc-virt (`remoteCwd`) есть → по пункту на каждую запись `openNewVendors()` с `id !== vendorOf(session.vendor).id`, `label = vendor = rec.id`, `target` = каталог; остаток — `null`. Нет каталога или сессии → все `null`. Экспорт из `menu.js`.
  - в `menuItems`: `item('agent', agentMenuItems(session).some(Boolean) ? remote : null)` вместо пункта `codex`
  - опенер: `'open-agent': (item) => winMan.openAgentInDir(item.vendor, { cwd: item.target })`
  - `pressMenu`: после проверки версии, если `action.item.id === 'agent'` — не закрывать меню и не звать опенер: `setMenu({ kind: 'items', session, items: agentMenuItems(session), cfg }, cfg.timeoutMs)`, `log('streamdock: меню «ещё», второй уровень «агент», сессия …')`, вернуть `{ status: 200, body: frame() }`. Второй уровень открывается всегда, даже с одним пунктом (решение из спеки). Нажатие пункта второго уровня идёт обычным путём (`runMenuItem`, меню закрывается).

- [ ] **Step 1: Write the failing tests**
  - `menu.test.js`: в `'всё есть — пять пунктов с целями'` ожидание `'codex'` → `'agent'`; `'каталог Windows — без terminal и agent'`; бывший `'codex-сессия — без codex'` → `describe('agentMenuItems')`: Claude-сессия (`vendor: ''`) → `['codex', 'agy', null, null, null]` по `label`; codex-сессия → `['agy', null, null, null, null]`; каталог с `;` или Windows → все `null`; `null` вместо сессии → все `null`. `createMenuOpeners`: `'open-agent'` зовёт `winMan.openAgentInDir('agy', { cwd: '/home/u/p' })` для `{id: 'open-agent', vendor: 'agy', target: '/home/u/p'}`.
  - `answers-menu.test.js`: в `setup` список опенеров `['terminal', 'zed', 'explorer', 'open-agent', 'pr']`; `it('«agent» открывает второй уровень: codex и agy, новая версия, ничего не открыто')`; `it('пункт второго уровня открывает агента и закрывает меню')` (опенер `open-agent` получил `target` каталога, кадр без `mode`); `it('второй уровень закрывается по timeoutMs, как меню «ещё»')`; у сессии `sess-other` (`vendor: 'codex'`) во втором уровне только `agy`.
- [ ] **Step 2: Run** `npx vitest run src/claude-wt/dock/menu.test.js src/claude-wt/dock/answers-menu.test.js` — FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npx vitest run` и `npx eslint src/` — зелёные.
- [ ] **Step 5: Commit** `feat(dock): клавиша agent в меню «ещё» открывает выбор агента (codex, agy)`

---

### Task 10: Тест-сторож литералов и документация

**Files:**
- Create: `src/claude-wt/vendors-sentinel.test.js`
- Modify: `docs/rules/codex-sessions.md:21-37` — `openAgentInDir(id)`, `agentLaunch(cfg, id)`, маршрут и команда выводятся из `vendors.js`
- Modify: `docs/rules/dock-answers.md:~167` — пункт меню «agent» и второй уровень вместо пункта codex
- Modify: `src/claude-wt/AGENTS.md` — строка в индексе тем: «агентов claude/codex/agy, нового агента | `src/claude-wt/vendors.js` (шапка)»
- Modify: `AGENTS.md`, раздел «Что держать в синхроне» — строка: «Новый агент — запись в `src/claude-wt/vendors.js`; `id` = `vendor` ccfzf, маршрут `/claude-wt/<id>-new`, топик `claude-<id>-new` и флаг `ccfzf --<id>-new` выводятся из него — менять вместе с таблицами ccfzf и ccfzf-picker.»

**Interfaces:**
- Consumes: всё выше; к этому шагу литералов в коде быть не должно.

- [ ] **Step 1: Write the test** `vendors-sentinel.test.js`: `it('вне vendors.js нет литералов агентов')` — рекурсивно `src/**/*.js` (через `node:fs` `readdirSync(…, {recursive: true})`), исключить `*.test.js`, каталоги `fixtures`, файл `src/claude-wt/vendors.js`; для каждой строки, которая после `trim()` не начинается с `//`, `*`, `/*`, проверить `/['"](codex|agy|codex-choices)['"]/`; собрать нарушения `файл:строка`, `expect(violations).toEqual([])`.
- [ ] **Step 2: Run** `npx vitest run src/claude-wt/vendors-sentinel.test.js` — PASS. Если FAIL — найденное место перевести на таблицу (это пропуск в Tasks 2–9), не ослаблять регулярку.
- [ ] **Step 3: Проверка, что сторож ловит:** временно дописать в любой `src/*.js` строку `const x = 'agy';`, запустить — FAIL с этим местом; убрать строку.
- [ ] **Step 4: Docs** — правки по списку Files.
- [ ] **Step 5: Run** `npx vitest run` и `npx eslint src/` — зелёные.
- [ ] **Step 6: Commit** `test(claude-wt): сторож литералов агентов; доки по таблице агентов`

---

## После всех задач

- `git log --oneline origin/master..` — 10 коммитов, по одному на задачу.
- `git push -u origin agent-vendor-table`. PR не открывать, на nb не выкатывать — решает head-сессия agents-unify-head.
