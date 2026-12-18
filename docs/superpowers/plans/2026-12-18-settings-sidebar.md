# Окно настроек: вкладки слева, поиск, автосохранение — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Окно настроек трея с колонкой вкладок слева (вкладка Claude разрезана на семь, блок `claude-wt` под разделителем), полем поиска по всем полям и автосохранением.

**Architecture:** Ручная разметка `tauri-app/src/index.html` перестраивается, загрузка полей и пять хранилищ не меняются. Чистая логика (совпадение с запросом, автосохранялка с debounce и очередью, «что изменилось») — в новом `tauri-app/src/settings-helpers.js`, тесты в `src/commands/settings-helpers.test.js` с поддельными DOM-объектами, как `placement-help.test.js`. `settings.js` только связывает их с DOM.

**Tech Stack:** ванильный JS-модуль во WebView Tauri v2 (`window.__TAURI__`), CSS, vitest.

**Spec:** `docs/superpowers/specs/2026-12-18-settings-sidebar-design.md`

## Global Constraints

- Хранилища и их вызовы не меняются: `save_settings`, `save_tile_zones`, `save_head_zones`, `save_claude_config` (с `projectIcons`); флаги `tileZonesLoadFailed`/`headZonesLoadFailed`/`claudeConfigLoadFailed` по-прежнему запрещают запись.
- Каждое поле с `data-cfg` остаётся в `index.html` ровно с теми же атрибутами: `src/commands/claude-config-fields.test.js` должен остаться зелёным без правок.
- Порядок колонки: поиск, General, Hotkeys, MQTT, заголовок `claude-wt`, Daemon, Terminal & files, Window icons, Head & children, Dashboard & board, Voice, Home Assistant, разделитель, Log.
- Debounce автосохранения 400 мс.
- Ширина колонки вкладок ~170px; тёмная палитра `style.css` (`#1e1e2e`, `#45475a`, акцент `#cba6f7`).
- `eslint src/`, `vitest run`, `cargo clippy -- -D warnings` зелёные.

## Review Focus

- Окно открылось, одно из чтений упало (`*LoadFailed`), пользователь правит другое поле → автосохранение не пишет хранилище, которое не загрузилось, и не стирает его (Task 4, тест на `buildSaveJobs`).
- Две правки подряд, пока первое сохранение ещё идёт → второе стартует после первого и несёт свежие значения, вызовы не накладываются (Task 1, тест очереди).
- Закрытие окна в пределах 400 мс после правки → правка записана (Task 4, `onCloseRequested` + `flush`).
- Набор хоткея или числа по буквам (`1000` с паузой) → ни одной записи до ухода с поля (Task 4: автосохранение слушает только `change`, не `input`).
- `get_settings` упал при открытии → автосохранение не пишет пустую форму в tray store и не стирает MQTT (Task 4, `settingsLoadFailed` в `buildSaveJobs`).
- Поиск, затем Esc → видна та же вкладка, что до поиска, ни одно поле не осталось скрытым, а подсказки `placement-help` показаны как до поиска (Task 3, тест `applySearch`: поиск свой атрибут `hidden` не трогает).

---

### Task 1: Чистые помощники — совпадение с запросом и автосохранялка

**Files:**
- Create: `tauri-app/src/settings-helpers.js`
- Test: `src/commands/settings-helpers.test.js`

**Interfaces:**
- Produces:
  - `matchesQuery(parts: string[], query: string): boolean` — пустой/пробельный запрос → `true`; иначе запрос без учёта регистра и пробелов по краям — подстрока хотя бы одной части.
  - `createAutosaver({ delayMs: number, save: () => Promise<void>, setTimer?, clearTimer? }): { schedule(): void, flush(): Promise<void>, pending(): boolean }` — `schedule` перезапускает таймер; по таймеру зовёт `save`; одновременно идёт не больше одного `save`; `schedule` во время идущего `save` приводит ровно к одному следующему вызову после него; `flush` отменяет таймер, ждёт идущий `save` и, если было отложенное, делает его, и резолвится, когда всё записано.
  - `normalizeLines(text: string): string` — строки с обрезанными краями, пустые выброшены, `\n`-склейка (тот же смысл, что `headZonesNorm` в `settings.js`).
  - `sameJson(a: unknown, b: unknown): boolean` — `JSON.stringify(a) === JSON.stringify(b)`.

- [ ] **Step 1: Написать падающие тесты**

```js
import { describe, it, expect, vi } from 'vitest';
import { matchesQuery, createAutosaver, normalizeLines, sameJson } from '../../tauri-app/src/settings-helpers.js';

describe('matchesQuery', () => {
  it('пустой запрос совпадает со всем', () => expect(matchesQuery(['x'], '  ')).toBe(true));
  it('ключ конфига по куску, без регистра', () =>
    expect(matchesQuery(['Red cards (min)', 'claudeWt.cacheRedMin'], 'CACHE')).toBe(true));
  it('нет совпадения', () => expect(matchesQuery(['MQTT Host', 'mqtt_host'], 'icon')).toBe(false));
});

describe('createAutosaver', () => {
  it('debounce: две правки за 400 мс — один save', async () => {
    vi.useFakeTimers();
    const save = vi.fn().mockResolvedValue();
    const a = createAutosaver({ delayMs: 400, save });
    a.schedule(); await vi.advanceTimersByTimeAsync(200); a.schedule();
    await vi.advanceTimersByTimeAsync(399); expect(save).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1); expect(save).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
  });
  it('правка во время идущего save — ровно один следующий save после него, не параллельно', async () => {
    // save держится незавершённым через ручной resolve; schedule() дважды во время него;
    // ожидание: после resolve и 400 мс — второй вызов, всего 2, максимум одновременных — 1
  });
  it('flush сразу пишет отложенное и ждёт его', async () => {
    // schedule(); await flush(); expect(save).toHaveBeenCalledTimes(1); expect(a.pending()).toBe(false)
  });
});

it('normalizeLines', () => expect(normalizeLines(' 1,6 \n\n1,7\n')).toBe('1,6\n1,7'));
it('sameJson', () => expect(sameJson({ a: [1] }, { a: [1] })).toBe(true));
```

Оба теста с комментарием в теле дописать кодом по описанию в комментарии.

- [ ] **Step 2: Прогнать — падают**

Run: `npx vitest run src/commands/settings-helpers.test.js`
Expected: FAIL, `settings-helpers.js` не найден.

- [ ] **Step 3: Реализовать `tauri-app/src/settings-helpers.js`** по Interfaces. ES-модуль без обращений к `window` и `document` на верхнем уровне (его импортирует vitest в node).

- [ ] **Step 4: Прогнать — проходят**

Run: `npx vitest run src/commands/settings-helpers.test.js` → PASS.

- [ ] **Step 5: Commit** — `feat(settings): pure helpers for search and autosave`.

---

### Task 2: Разметка и стили — колонка слева, семь вкладок claude-wt

**Files:**
- Modify: `tauri-app/src/index.html` (весь `nav#tabs` и `section[data-tab="claude"]`)
- Modify: `tauri-app/src/style.css:281-340` (вкладки, группы) и раскладка `body`
- Modify: `tauri-app/AGENTS.md:15` — описание окна (вкладки слева, блок claude-wt, поиск, автосохранение по `change`), в том же PR
- Modify: `tauri-app/src-tauri/src/lib.rs` — окно настроек `.inner_size(480.0, 780.0)` → `.inner_size(760.0, 780.0)`
- Test: `src/commands/settings-layout.test.js`

**Interfaces:**
- Produces (для Task 3 и 4):
  - `<input type="search" id="settings-search" placeholder="Search…">` вверху колонки.
  - `nav#tabs`: кнопки `.tab[data-tab]` с id `general`, `hotkeys`, `mqtt`, `cw-daemon`, `cw-terminal`, `cw-icons`, `cw-heads`, `cw-dashboard`, `cw-voice`, `cw-ha`, `log`; перед `cw-daemon` — `<div class="tab-group">claude-wt</div>`, перед `log` — `<hr class="tab-sep">`.
  - На каждую кнопку — `section[data-tab="<id>"]` с тем же id; у каждой секции, кроме `log`, атрибут `data-title="<подпись вкладки>"`.
  - Каждое поле формы — внутри `.field` (уже так).

Раскладка групп по вкладкам — таблица в спеке, раздел «Вкладки»; `<h3 class="group">`, повторяющий имя вкладки, удалить, остальные группы (в Daemon — Inboxes) оставить. Заметку «Fields below live in the node YAML config…» поставить в начало каждой claude-wt-вкладки, где есть `data-cfg`-поля. Подписи кнопок — дословно из Global Constraints. Галка `claude_wt_enabled` и `tile_zones` — по таблице спеки.

Вёрстка: `body` — flex-строка, слева колонка (поиск + `nav#tabs` вертикально, ширина ~170px, `border-right` `#45475a`), справа `form` с прокруткой; нижняя панель `.actions` (Save, Open config, `#status`) прилипает к низу правой части. `.tab` — блочная, активная с фоном, а не подчёркиванием; `.tab-group` — мелкий заголовок капсом, цвет `#89b4fa`, как `.group`.

- [ ] **Step 1: Падающий тест разметки** — `src/commands/settings-layout.test.js` читает `index.html` (как `claude-config-fields.test.js:122`) и проверяет:
  - id кнопок `.tab` в порядке из Interfaces;
  - `class="tab-group"` с текстом `claude-wt` стоит в разметке между кнопками `mqtt` и `cw-daemon`;
  - множество `data-tab` у `<section` равно множеству у кнопок;
  - `data-cfg="claudeWt.cacheRedMin"` лежит внутри `section[data-tab="cw-dashboard"]` (срез html от открытия секции до её `</section>`), `id="tile_zones"` — внутри `cw-heads`, `id="inbox_pause"` — внутри `cw-daemon`, `data-cfg="homeassistant.slots"` — внутри `cw-ha`;
  - `id="settings-search"` есть.
- [ ] **Step 2:** `npx vitest run src/commands/settings-layout.test.js` → FAIL.
- [ ] **Step 3:** Перестроить `index.html`, `style.css`, размер окна в `lib.rs`.
- [ ] **Step 4:** `npx vitest run` (весь набор, включая `claude-config-fields.test.js`) → PASS; `cd tauri-app/src-tauri && . "$HOME/.cargo/env" && cargo clippy -- -D warnings` → без предупреждений (через `rtk proxy`, иначе хук прячет предупреждения).
- [ ] **Step 5: Commit** — `feat(settings): sidebar tabs, split the Claude tab into claude-wt tabs`.

---

### Task 3: Поиск

**Files:**
- Modify: `tauri-app/src/settings-helpers.js` (добавить `applySearch`)
- Modify: `tauri-app/src/settings.js` (обработчики поиска, `showTab`)
- Modify: `tauri-app/src/style.css` (`.tab.no-hits`, `.search-title`, класс режима поиска)
- Test: `src/commands/settings-helpers.test.js`

**Interfaces:**
- Consumes: `matchesQuery` (Task 1), разметка Task 2.
- Produces: `applySearch(root, query: string, activeTab: string): { hits: Record<string, number> }`. Работает на любом объекте с `querySelectorAll`:
  - скрывает только классом `search-miss` (CSS: `.search-miss { display: none !important; }`), атрибут `hidden` не трогает: любое авторское `display:` бьёт `[hidden]`, а `hidden` у блоков `data-placement-help` ставит `placement-help.js`;
  - непустой запрос — у `root` класс `searching`; каждой `section[data-tab]` (кроме `log`) — `search-miss`, если совпадений 0; каждому `.field` внутри — `search-miss`, если `!matchesQuery([текст label, текст small, data-cfg и id его input/select/textarea], query)`; `.group` и `.tab-note` — `search-miss`, если до следующего `.group` нет совпавшего `.field`; кнопке `.tab` — класс `no-hits`, если у её секции 0 совпадений;
  - пустой запрос — `searching`, все `search-miss` и `no-hits` сняты, видимость вкладок снова решает класс `active` (`activeTab` не меняется).

В режиме `searching` CSS показывает все секции разом (поверх правила `section[data-tab] { display:none }`), над каждой — её `data-title` (`::before { content: attr(data-title) }`, класс `search-title` для стиля не обязателен), секция `log` скрыта.

Связка в `settings.js`: `input` на `#settings-search` → `applySearch(document, value, currentTab)`; Esc в поле → очистить и `applySearch(..., '')`; Ctrl+F в окне → `preventDefault()` (иначе WebView2 откроет свою панель поиска), фокус и выделение поля; клик по вкладке во время поиска → очистить поиск, потом `showTab`.

- [ ] **Step 1: Падающие тесты** `applySearch` на поддельном дереве (две секции, в одной поле с `data-cfg="claudeWt.cacheRedMin"`, в другой `mqtt_host`):
  - запрос `cache` → секция с `cacheRedMin` видима, вторая `hidden`, кнопка второй вкладки с `no-hits`, `hits` = `{ <id1>: 1, <id2>: 0 }`;
  - затем запрос `''` → ни у одного узла класса `search-miss`, `no-hits` ни у одной кнопки, `searching` снят; узел с заранее выставленным `hidden = true` остался `hidden` (поиск его не трогал).
- [ ] **Step 2:** `npx vitest run src/commands/settings-helpers.test.js` → FAIL.
- [ ] **Step 3:** Реализовать `applySearch`, связку в `settings.js`, CSS.
- [ ] **Step 4:** `npx vitest run` → PASS.
- [ ] **Step 5: Commit** — `feat(settings): search across all settings tabs`.

---

### Task 4: Автосохранение

**Files:**
- Modify: `tauri-app/src/settings.js` (обработчик `submit` → `saveChanged()`, подписки на правки, закрытие окна)
- Modify: `tauri-app/src/settings-helpers.js` (добавить `buildSaveJobs`)
- Modify: `tauri-app/src-tauri/capabilities/default.json` (`core:window:allow-destroy` — нужен `onCloseRequested`)
- Test: `src/commands/settings-helpers.test.js`

**Interfaces:**
- Consumes: `createAutosaver`, `normalizeLines`, `sameJson` (Task 1).
- Produces: `buildSaveJobs(state): string[]` — какие хранилища писать, по порядку из `['settings', 'tileZones', 'headZones', 'claudeConfig']`. `state = { settings, settingsSaved, settingsLoadFailed, tileZones, tileZonesSaved, tileZonesLoadFailed, headZones, headZonesSaved, headZonesLoadFailed, claudePatch, claudeConfigLoadFailed }`; хранилище попадает, если изменилось (`!sameJson` для settings, `normalizeLines` для зон, непустой `claudePatch`) **и** его `*LoadFailed` ложен. Изменившееся, но не загрузившееся хранилище возвращается отдельно: `buildSaveJobs` отдаёт `{ jobs: string[], blocked: string[] }`.

Поведение `settings.js`:
- Новый флаг `settingsLoadFailed` — `get_settings` отклонён при открытии (сейчас только `console.error`): tray store тогда не пишется, иначе пустая форма сотрёт MQTT.
- После `loadSettings` запоминаются снимки `settingsSaved` (объект, который собирает нынешний `submit`, — вынести сборку в `collectSettings()`) и `tileZonesSaved`; `headZonesLoaded` переименовать в `headZonesSaved` по смыслу или оставить.
- `saveChanged()`: собирает state, зовёт только вызовы из `jobs`, после успеха снимком становится отправленное значение (не то, что сейчас в DOM: его могли поправить, пока шёл вызов); для `blocked` — нынешняя строка `not saved — the field did not load when the window opened, reopen settings` в статус. Статусы и цвета — как сейчас.
- `const autosaver = createAutosaver({ delayMs: 400, save: saveChanged })`.
- `form` слушает только `change` (делегированно, не `input`) → `autosaver.schedule()`. Галки и селекты дают `change` сразу, текст, числа, хоткеи и textarea — при уходе с поля или Enter: недописанный хоткей не регистрируется, а `claudeWt.interval` не уходит в живой конфиг как `1` по пути к `1000`. Галка `inbox_pause` и поле поиска в автосохранение не идут (у паузы свой мгновенный вызов).
- Кнопка Save / `submit` (в том числе Enter в поле, ещё не потерявшем фокус) и закрытие окна всегда делают проход сохранения: `await autosaver.flush(); await saveChanged();` в очереди автосохранялки (можно как `schedule` + `flush`) — поле в фокусе ещё не дало `change`. Ничего не изменилось — `buildSaveJobs` вернёт пусто, вызовов нет.
- `window.__TAURI__.window.getCurrentWindow().onCloseRequested(async () => { ...тот же проход... })`. Rust окно настроек при закрытии не прячет (`lib.rs` без `CloseRequested`/`prevent_close`, проверено head 18.12), так что уничтожение после обработчика — прежнее поведение; ему нужно право `core:window:allow-destroy`.
- Пока окно грузится (`loadSettings` не завершён), `schedule` не зовётся: правка до загрузки ушла бы пустыми полями.

- [ ] **Step 1: Падающие тесты `buildSaveJobs`:**
  - изменён только `mqtt_host` → `{ jobs: ['settings'], blocked: [] }`;
  - tile zones отличаются только пробелами и пустыми строками → не в `jobs`;
  - `claudePatch = { 'claudeWt.cacheRedMin': 25 }`, `claudeConfigLoadFailed: true` → `jobs` без `claudeConfig`, `blocked: ['claudeConfig']`;
  - ничего не изменилось → `{ jobs: [], blocked: [] }`;
  - `settingsLoadFailed: true` и изменён `mqtt_host` → `{ jobs: [], blocked: ['settings'] }`.
- [ ] **Step 2:** `npx vitest run src/commands/settings-helpers.test.js` → FAIL.
- [ ] **Step 3:** Реализовать `buildSaveJobs`, переделать `settings.js`, право в capabilities.
- [ ] **Step 4:** `npx vitest run` → PASS; `npx eslint src/` → чисто; `cargo build` в `tauri-app/src-tauri` → собирается.
- [ ] **Step 5: Commit** — `feat(settings): autosave edits 400 ms after the last change`.

---

### Task 5: Выкатка и живая проверка на nb

Стас ок 18.12: «после написания сразу выкатывай, проверь и мержи, я должен увидеть законченный результат, если не произойдёт непредвиденного». Порядок: PR → CI зелёный → выкатка ветки на nb → живая проверка → мерж → выкатка master. Выкатка — `./data/scripts/deploy-pc.sh` (цель `nb.popstas.pro`), через захват `claude-wt deploy`. Трей пересобирается на nb.

Проверить вживую (без синтетического ввода на nb, память `nb-no-synthetic-input`: смотреть скриншотом окна и по файлам):
- колонка слева в заданном порядке, блок `claude-wt` с заголовком;
- конфиг nb до и после правки одного YAML-поля через окно: изменился ровно этот ключ (бэкап конфига `.bak-<дата>` до проверки);
- лог `data/windows11-manager.log` без предупреждений о хоткее после правки другого поля.
Ввод в окно делает Стас; исполнитель готовит чек-лист из трёх пунктов выше.
