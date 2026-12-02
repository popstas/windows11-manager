# Дети не мигают на панели задач в тихих режимах звонка — план

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** в режимах звонка `no children` и `off` кнопка окна WezTerm дочерней сессии не мигает «непросмотрено» после конца хода и не возвращает спрятанную кнопку.

**Architecture:** две чистые функции (режим по флаг-файлам, «гасит ли подавление кнопку ребёнка») и проводка в тик `src/mqtt/taskbar.js` и `src/mqtt/taskbar-hide.js`: признак складывается с `quietHidesButton` и идёт в уже существующий аргумент `quiet` у `taskbarLook` / в `hasSignal`. Кто ребёнок — общий экземпляр `createChildIds` из `service.js`.

**Tech Stack:** Node ESM, vitest (`npm test`), eslint (`npm run lint`).

**Spec:** `docs/superpowers/specs/2026-12-02-taskbar-children-quiet-design.md`

## Global Constraints

- Подавление включено, если в `os.homedir()` есть `.wezterm-bell-off` или `.wezterm-bell-children-off` (константы `BELL_FLAG_OFF`, `BELL_FLAG_CHILDREN_OFF` из `bell-children-helpers.js`, новых литералов не заводить).
- Гасится только конец хода: `review` и `idle`. `question`, `active`, полоса (`shell` 2%), мигание кеша (`cacheWarn`) — без изменений.
- Явная отметка сильнее подавления: `mark === 'unread'` (уже через `byMark` в `taskbarLook`) и `agentUnread === true`.
- Fail-open: список детей пуст/не прочитан — никто не подавлен.
- Звонок, `.wezterm-bell-quiet`, `bellQuietKeys`, `isQuietAgent` — не трогать.
- Комментарии, названия тестов и `assert` — по-русски; имён живых сессий и хостов в репозиторий не писать (репозиторий публичный).
- Бюджет опроса (AGENTS.md): новых сетевых чтений нет; `existsSync` на двух локальных файлах раз в тик допустим.

## Review Focus

1. Ребёнок уже горит оранжевым, режим переключили на `no children` — кнопка гаснет на ближайшем тике (`flash: false`, не `null`). Тест в задаче 2.
2. Режим вернули в `all` — непросмотренный review ребёнка загорается снова, idle остаётся тёмным. Тест в задаче 2.
3. Служба только стартовала, каталог детей ещё не прочитан (`childIds()` → пустой Set) — мигают все. Тест в задаче 2.
4. Вопрос ребёнка в тихом режиме мигает, работа ребёнка рисует зелёную полосу. Тест в задаче 2.
5. Спрятанная кнопка ребёнка в тихом режиме не возвращается на его review, но возвращается на его вопрос. Тест в задаче 3.

---

### Task 1: чистые функции

**Files:**
- Modify: `src/claude-wt/bell-children-helpers.js` (экспорт)
- Modify: `src/claude-wt/taskbar-helpers.js` (экспорт)
- Test: `src/claude-wt/bell-children-helpers.test.js`, `src/claude-wt/taskbar-helpers.test.js`

**Interfaces:**
- Produces: `bellMutesChildren(exists: (name: string) => boolean): boolean` в `bell-children-helpers.js` — `true`, если `exists(BELL_FLAG_OFF) || exists(BELL_FLAG_CHILDREN_OFF)`.
- Produces: `childHidesButton(agent: {sessionId, agentUnread}, children: Set<string>, muted: boolean): boolean` в `taskbar-helpers.js` — `muted && children.has(agent?.sessionId) && agent?.agentUnread !== true`. `agent` бывает `undefined`: в `taskbar-hide.js` `signalOf` зовётся для всех сессий набора, а `agentOf` знает только кандидатов.

- [ ] **Step 1: тесты**

```js
describe('bellMutesChildren', () => {
  it('off и children-off подавляют, без флагов — нет', () => {
    expect(bellMutesChildren(n => n === BELL_FLAG_OFF)).toBe(true);
    expect(bellMutesChildren(n => n === BELL_FLAG_CHILDREN_OFF)).toBe(true);
    expect(bellMutesChildren(() => false)).toBe(false);
  });
});
describe('childHidesButton', () => {
  const kids = new Set(['c']);
  it('ребёнок в тихом режиме гасится', () => {
    expect(childHidesButton({ sessionId: 'c' }, kids, true)).toBe(true);
  });
  it('не ребёнок, режим all, «непросмотрено» в слоте — не гасится', () => {
    expect(childHidesButton({ sessionId: 'h' }, kids, true)).toBe(false);
    expect(childHidesButton({ sessionId: 'c' }, kids, false)).toBe(false);
    expect(childHidesButton({ sessionId: 'c', agentUnread: true }, kids, true)).toBe(false);
  });
  it('нет агента (окно не кандидат) — не гасится и не падает', () => {
    expect(childHidesButton(undefined, kids, true)).toBe(false);
  });
});
```

- [ ] **Step 2:** `npx vitest run src/claude-wt/bell-children-helpers.test.js src/claude-wt/taskbar-helpers.test.js` — FAIL (нет экспорта).
- [ ] **Step 3:** реализовать обе функции, doc-комментарий со ссылкой на спеку и решения Стаса 02.12 (1a, 2a).
- [ ] **Step 4:** тот же прогон — PASS.
- [ ] **Step 5:** коммит `feat(taskbar): правило подавления детей по режиму звонка`.

### Task 2: тик кнопок WezTerm

**Files:**
- Modify: `src/mqtt/taskbar.js` (`startTaskbarState`, `tick`, шапка-комментарий)
- Modify: `src/mqtt/service.js:95-113` — один `const childIds = createChildIds({ winMan, log })` на доску и панель
- Test: `src/mqtt/taskbar.test.js`

**Interfaces:**
- Consumes: `bellMutesChildren`, `childHidesButton` (задача 1); `createChildIds` (`src/claude-wt/child-ids.js`) — функция без аргументов → `Set<string>`.
- Produces: `startTaskbarState({ ..., childIds = () => new Set(), childrenMuted = () => bellMutesChildren(n => fs.existsSync(path.join(os.homedir(), n))) })`.

Перед работой в worktree — `npm ci` (`node_modules` нет).

В `tick()` режим читается один раз, после раннего выхода `!windows.length && !applied.size`; `childIds()` зовётся только при `muted`; аргумент `quiet` у `taskbarLook` становится `quietHidesButton(a) || childHidesButton(a, children, muted)`. Строка в лог — при смене `muted`, одна на смену, начальное значение `false` (на старте в режиме `all` строки нет): `taskbar: дети ${muted ? 'не мигают' : 'мигают'} (режим звонка)`. Экземпляр `createChildIds` теперь общий: префикс сообщения `streamdock:` в `child-ids.js:40` сменить на `children:`, шапку-комментарий «Id дочерних сессий head для доски StreamDock» обобщить (тест префикс не сверяет).

- [ ] **Step 1: тесты** — `setup()` получает `children = new Set()` и `world.muted`, передаёт `childIds: () => children`, `childrenMuted: () => world.muted`. Окно 1 — ребёнок `s1`, окно 2 — обычная `s2`:
  - `тихий режим: непросмотренный review ребёнка не мигает, обычной — мигает` — после тика есть `['flash', 2, true]`, нет `['flash', 1, true]`.
  - `горящий ребёнок гаснет при включении режима` — `muted=false`, review непросмотрен → `['flash', 1, true]`; `muted=true`, тик → `['flash', 1, false]`.
  - `режим all снова зажигает review, idle остаётся тёмным` — review: `muted` true→false даёт `['flash', 1, true]`; idle: тот же переход вспышки не даёт.
  - `вопрос и работа ребёнка в тихом режиме как раньше` — question → `['progress', 1, 8, 22]` и `['flash', 1, true]`; active → `['progress', 1, 2, 100]`.
  - `отметка службы зажигает ребёнка и в тихом режиме` — свой `setup()`: `muted=true`, review просмотрен (`seen[1]=true`), `svc.markUnread('s1')` → `['flash', 1, true]`.
  - `«непросмотрено» в слоте зажигает ребёнка и в тихом режиме` — отдельный `setup()`: `muted=true`, review, `seen[1]=false`, `unread[1]=true` → `['flash', 1, true]` (session-unread откатывает `focusedAt`, поэтому `seen=false`).
  - `список детей пуст — мигают все` — `children` пуст, `muted=true`, review → `['flash', 1, true]`.
  - `childIds не зовётся в режиме all`.
- [ ] **Step 2:** `npx vitest run src/mqtt/taskbar.test.js` — новые FAIL.
- [ ] **Step 3:** проводка в `taskbar.js` и `service.js`.
- [ ] **Step 4:** `npm test && npm run lint` — PASS.
- [ ] **Step 5:** коммит `feat(taskbar): дети не мигают концом хода в режимах no children и off`.

### Task 3: спрятанная кнопка ребёнка не возвращается

Решение head 02.12 (по цели Стаса «уменьшить отвлечения»): конец хода ребёнка в тихом режиме — не сигнал; вопрос и «непросмотрено» в слоте — сигнал. Следствия, принятые сознательно (сверка coord, п. 2 → head «a»): `wantedHidden` прячет из набора пикера всё без сигнала, поэтому **видимая** кнопка устаревшего ребёнка с непросмотренным review в тихом режиме тоже прячется; `statusOf` перестаёт отвечать «session needs attention» на явный `hide` такого ребёнка; правило касается детей и в Windows Terminal (`terminalWindowsOf` берёт оба терминала) — это прятание кнопок, а не мигание, которое wt рисует сам.

**Files:**
- Modify: `src/claude-wt/taskbar-hide-helpers.js` (`hasSignal`)
- Modify: `src/mqtt/taskbar-hide.js` (тик около строки 340; параметры `childIds`, `childrenMuted` как в задаче 2)
- Modify: `src/mqtt/service.js` — тот же `childIds` в `startTaskbarHide`
- Test: `src/claude-wt/taskbar-hide-helpers.test.js`, `src/mqtt/taskbar-hide.test.js`

**Interfaces:**
- Produces: `hasSignal(agent, { childHidden = false } = {})` — при `childHidden` review не сигнал; `question` — сигнал всегда.

- [ ] **Step 1: тесты** — `hasSignal({agentState:'review', agentSeen:false}, {childHidden:true})` → `false`; с `question` → `true`; без второго аргумента — как раньше. В `taskbar-hide.test.js` расширить `setup()`: опции `children` и `world.muted` → `childIds`/`childrenMuted`, поле `agentUnread` в моке `claudeWtWindowAgents` (строки 62–68). Тесты на тике:
  - спрятанный ребёнок в тихом режиме на review остаётся спрятанным;
  - на question возвращается (`addTab`);
  - с `agentUnread` возвращается (`addTab`);
  - сессия набора, не попавшая в кандидаты (`agentOf` без записи), при `muted` тик не роняет — прятание остальных идёт.
- [ ] **Step 2:** прогон — FAIL.
- [ ] **Step 3:** реализация; `childHidden = childHidesButton(agent, children, muted)`.
- [ ] **Step 4:** `npm test && npm run lint` — PASS.
- [ ] **Step 5:** коммит `feat(taskbar-hide): конец хода ребёнка в тихом режиме не возвращает кнопку`.

### Task 4: документация, PR, выкатка на nb

- [ ] **Step 1:** AGENTS.md:588 («A third one: taskbar buttons of WezTerm windows») — одна-две фразы про подавление детей (флаги, `createChildIds`, явная отметка сильнее, fail-open) и кто считается ребёнком: любая сессия с записью в `children`, включая вложенный head (coord) и сироту, чей head умер, пока запись не снята `head adopt --release` — как у звонка. AGENTS.md:640 (taskbar-hide) — review ребёнка в тихом режиме не сигнал, следствия из задачи 3. README не трогать: мигания там нет.
- [ ] **Step 2:** коммит `docs: дети не мигают в тихих режимах звонка`, push ветки `feat/taskbar-children-quiet`, PR в `master`. Мержа нет до ока Стаса.
- [ ] **Step 3 (по оку Стаса):** выкатка ветки на nb до мержа: `BRANCH=feat/taskbar-children-quiet ./data/scripts/deploy-pc.sh --no-build` из основного каталога `~/projects/js/windows11-manager`. Проверить, что живой один `node src/index.js mqtt` с `ppid` трея.
- [ ] **Step 4: живая проверка на nb** — окно ребёнка WezTerm в `idle`/`review`, кнопка горит; режим звонка `no children` (кнопка в пикере) → кнопка гаснет за ≤3 с; строка `taskbar: дети не мигают` в логе трея; кнопка head с непросмотренным review горит; режим `all` → review ребёнка загорается снова.
- [ ] **Step 5:** мерж PR, на nb `git checkout master && git pull --ff-only` в `C:\projects\js\windows11-manager`; master сдвинулся — выкатить master заново.
