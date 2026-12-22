# defaultZones Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** новое окно сессии встаёт в зону по умолчанию активного монитора и не прыгает на место тёзки.

**Architecture:** новый модуль `src/claude-wt/default-zone.js` выбирает зону и ставит окно; его зовут две существующие дороги в `project.js`. Поле в окне настроек идёт тем же путём, что `headZones`: textarea, Rust-команда, node CLI, точечная правка YAML.

**Tech Stack:** Node ESM, vitest, Tauri (Rust), YAML.

**Spec:** `docs/superpowers/specs/2026-12-22-default-zones-design.md`

## Global Constraints

- Ключа `claudeWt.defaultZones` нет или он пуст - поведение не меняется ни на одной дороге.
- Форма зоны `{ monitor, position }`, целые от 1, нумерация кода (`getSortedMonitors`).
- Никаких новых вызовов в тике демона (`docs/rules/polling-budget.md`).
- Причины отказа - `warn` с префиксом `[claude-wt]`; отказ зоны не отменяет открытие и фокус.
- Правка YAML точечная, комментарии живого конфига целы.

## Review Focus

- Курсор на мониторе без зоны: окно по центру этого экрана, а не в первой зоне списка (Task 2).
- Откат ребёнка head (`placeOld`): в зону по умолчанию не попадает (Task 2).
- Возврат закрытой сессии через `resumeClaudeSession`: зона не применяется (Task 2).
- Постановка не удалась (`placeWindow` вернул `false`): пометки `no-autoplace` нет, работает прежняя дорога (Task 2).
- Поле настроек не загрузилось: пустая textarea не стирает `defaultZones` из YAML (Task 3).

---

### Task 1: Конфиг

**Files:**
- Modify: `src/claude-wt/head-zones-helpers.js`, `src/claude-wt/daemon-helpers.js` (умолчания у `headZones`, нормализация рядом с `headZonesFrom`), `config.example.yaml`
- Test: `src/claude-wt/head-zones-helpers.test.js`

**Interfaces:**
- Produces: `normalizeDefaultZones(raw) → { zones: {monitor:number, position:number}[], problems: string[] }`; `getClaudeWtConfig()` отдаёт `defaultZones` (умолчание `[]`) и `defaultZonesProblems`.

- [ ] **Step 1: тесты**

```js
expect(normalizeDefaultZones(undefined)).toEqual({ zones: [], problems: [] });
expect(normalizeDefaultZones([{ monitor: 1, position: 1 }, { monitor: 2, position: 3 }]).zones)
  .toEqual([{ monitor: 1, position: 1 }, { monitor: 2, position: 3 }]);
// не список, нецелое, ноль - выброшены с причиной
expect(normalizeDefaultZones({ 1: 1 })).toMatchObject({ zones: [], problems: [expect.stringContaining('claudeWt.defaultZones')] });
expect(normalizeDefaultZones([{ monitor: 0, position: 1 }]).problems).toHaveLength(1);
// второй раз тот же монитор: первая запись остаётся, вторая - причина
const dup = normalizeDefaultZones([{ monitor: 1, position: 1 }, { monitor: 1, position: 2 }]);
expect(dup.zones).toEqual([{ monitor: 1, position: 1 }]);
expect(dup.problems).toHaveLength(1);
```

- [ ] **Step 2:** `npx vitest run src/claude-wt/head-zones-helpers.test.js` - FAIL, функции нет.
- [ ] **Step 3:** реализовать `normalizeDefaultZones` и подключить в `daemon-helpers.js`; в `config.example.yaml` рядом с `headZones` - закомментированный пример и три строки пояснения (активный монитор, первая зона без курсора, исключения).
- [ ] **Step 4:** тот же прогон и `npx vitest run src/claude-wt/daemon-helpers.test.js` - PASS.
- [ ] **Step 5:** коммит `feat(claude-wt): ключ defaultZones`.

### Task 2: Постановка окна

**Files:**
- Create: `src/claude-wt/default-zone.js`, `src/claude-wt/default-zone.test.js`
- Modify: `src/claude-wt/head-zones.js`, `src/claude-wt/project.js`, `src/claude-wt/session-new.js`, `docs/rules/head-zones.md`
- Test: `src/claude-wt/project-place.test.js`, `src/claude-wt/project.test.js`, `src/claude-wt/session-new.test.js`

**Interfaces:**
- Consumes: `cfg.defaultZones`, `cfg.defaultZonesProblems`; `resolveZone`, `monitorOfRect`, `getMonitorByPoint`, `toWindowSpace`, `markNoAutoplace`, `placeWindowByConfig(rule, {isBulk})`.
- Produces:
  - `fancyMonitorAt(point) → number|null` в `head-zones.js`: `getMonitorByPoint(point)`, его границы через `toWindowSpace(bounds, scale)`, затем `monitorOfRect` по `connectedMonitors`. Точку саму в пространство окон не переводить (`docs/rules/fancyzones-dpi.md`).
  - `placeInDefaultZone(win, cursor, { raise = true } = {}, deps = {}) → Promise<boolean>` в `default-zone.js`; `true` - окно стоит в зоне и помечено.

Порядок в `placeInDefaultZone`: конфиг не прочитался или список пуст - `false`; `cursor?.noAutoplace` - `false`; есть `cursor` - зона его монитора, нет такой - `false`; нет `cursor` - `defaultZones[0]`; `resolveZone` вернул `error` - `warn` и `false`; постановка (`isBulk: !raise`, без `desktop`); бросила или вернула `false` - `warn` и `false`; `markNoAutoplace(win.id)`; строка журнала `[claude-wt] default zone m:p`.

- [ ] **Step 1: тесты `default-zone.test.js`** (зависимости аргументом), имена и ожидания:
  - `ставит в зону монитора под курсором`: зоны 1:1, 2:3, 3:1, `monitorAt` → 2 - `resolveZone` получил `{monitor: 2, position: 3}`, `place` получил `{window: id, ...rect}` без `desktop`, пометка поставлена, ответ `true`.
  - `монитор под курсором без зоны` - `false`, `place` не звали.
  - `без курсора - первая зона списка`.
  - `Ctrl (cursor.noAutoplace) - false`.
  - `пустой defaultZones - false`, `resolveZone` не звали.
  - `зона не разрешилась - warn и false`; `place вернул false` и `place бросил` - `false`, пометки нет.
  - `raise: false - isBulk: true`.
- [ ] **Step 2: тесты дорог**:
  - `project-place.test.js`: `placeSpawnedWindow(..., { defaultZone: true })` - зона главнее слота, ответ `null` (стол не назначен); зона не применилась - прежняя дорога; без `defaultZone` зону не спрашивают.
  - `project.test.js`: `openClaudeProject` с курсором, `openAgentInDir`, `openShellInDir` просят зону; `resumeClaudeSession` - нет, и курсор у него работает как раньше.
  - `session-new.test.js`: без `headId` и `zone` зона просится; откат ребёнка `placeOld` зовётся без `defaultZone`.
- [ ] **Step 3:** прогнать эти файлы - FAIL.
- [ ] **Step 4:** реализовать. `focusSpawnedWindow` передаёт в `place` пятый аргумент `{ raise, defaultZone: true }` (все её зовущие, кроме ребёнка со своим `place`, открывают новое). `focusNewTerminalWindow` получает `defaultZone = false`: зона раньше `placeAt`; `true` ставят `openClaudeProject`, `openInDir` и `session-new`. Зависимость подменяется ключом `placeDefault`.
- [ ] **Step 5:** `npx vitest run src/claude-wt` - PASS; абзац о `defaultZones` в `docs/rules/head-zones.md` (порядок, исключения, почему пометка).
- [ ] **Step 6:** коммит `feat(claude-wt): новые окна в зоне активного монитора`.

### Task 3: Вкладка Placement

**Files:**
- Create: `src/commands/default-zones-commands.js`, `src/commands/default-zones-commands.test.js`
- Modify: `src/index.js`, `tauri-app/src-tauri/src/lib.rs`, `tauri-app/src/index.html`, `tauri-app/src/settings.js`, `tauri-app/src/settings-helpers.js`, `tauri-app/AGENTS.md`, `config.example.yaml` (упоминание вкладки), комментарий со списком полей в `src/commands/claude-config-fields.js`
- Test: `src/commands/settings-layout.test.js`, `src/commands/settings-helpers.test.js`

**Interfaces:**
- Consumes: `normalizeDefaultZones`, `parseTileZonesText`, `formatTileZonesText`, `patchConfigScalar(raw, 'claudeWt', 'defaultZones', value, { render })`.
- Produces: `readDefaultZonesText() → string`, `writeDefaultZonesText(text) → zones`; CLI `claude-wt default-zones get|set <text>`; Rust `get_default_zones`, `save_default_zones` (и в `generate_handler!`); задание `defaultZones` в `buildSaveJobs` между `tileZones` и `headZones`.

- [ ] **Step 1: тесты**:
  - `set` пишет `defaultZones: [{ monitor: 1, position: 1 }, { monitor: 2, position: 3 }, { monitor: 3, position: 1 }]` одной строкой, остальной файл байт в байт, CRLF цел; повторная запись заменяет значение; пустой текст убирает ключ; `1,1\n1,2` и `abc` - ошибка, файл не тронут.
  - `settings-layout.test.js`: `cw-heads` → `cw-placement`; на ней `default_zones`, `tile_zones`, `head_zones`, `cfg_claude_wt_desktop`, `cfg_claude_wt_child_placement`; `default_zones` раньше `tile_zones`.
  - `settings-helpers.test.js`: изменённое `defaultZones` даёт задание; с `defaultZonesLoadFailed: true` уходит в `blocked`.
- [ ] **Step 2:** прогнать - FAIL.
- [ ] **Step 3:** реализовать по образцу `head-zones` во всех файлах. Тексты:
  - кнопка и `data-title`: `Placement`;
  - подпись: `Default zones for new windows (one "monitor,position" pair per line, one per monitor)`, placeholder `1,1&#10;2,3&#10;3,1`;
  - подсказка: `A new session window opens in the zone of the active monitor (the one with the mouse pointer), or in the first zone when the pointer is unknown. A monitor without a zone: centered, as before. Not for head children, Ctrl+Enter in the picker or reopened sessions. The active monitor comes from the picker: Settings → Window popup → "Open sessions on active display". Lives in the node config (claudeWt.defaultZones), saved separately and only when changed. Empty = off.`
- [ ] **Step 4:** `npm test`, `npm run lint` - PASS; Rust собирается при выкатке на nb.
- [ ] **Step 5:** коммит `feat(settings): вкладка Placement и поле Default zones`.

### Task 4: Деплой на Windows

- [ ] **Step 1:** PR в `master`; в описании - строки «оценка ~140, факт» и вывод тестов.
- [ ] **Step 2:** `BRANCH=feat/default-zones ./data/scripts/deploy-pc.sh` из основного каталога (полная сборка: менялся Rust); проверить, что живой процесс поднялся на коммите ветки.
- [ ] **Step 3:** бэкап живого конфига nb (`docs/rules/live-config.md`), затем на nb `node src/index.js claude-wt default-zones set "1,1<LF>2,3<LF>3,1"`; diff с бэкапом - ровно одна строка `defaultZones`.
- [ ] **Step 4:** живая проверка: просьба новой сессии `home` с курсором на каждом из трёх мониторов и одна без курсора. Через 15 с после привязки окно стоит в 1:1, 2:3, 3:1 и 1:1. Ребёнок head встаёт по `headZones`. `default-zones get` отдаёт три строки. Свои пробные окна закрыть.
- [ ] **Step 5:** `claude-wt deploy check --target nb:windows11-manager --branch feat/default-zones`, мерж, nb обратно на `master`, проверка процесса.
