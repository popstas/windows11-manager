# Inbox Pause Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Пауза всех входящих (inbox'ов) из трея и окна настроек: пока стоит — окна не открываются, после снятия накопившееся открывается; пауза только в памяти службы.

**Architecture:** Флаг паузы живёт в `startInboxes` (node-служба `src/index.js mqtt`). Служба принимает http-команды `inbox-pause|resume|status` (только с 127.0.0.1, не MQTT) и пишет трею служебную строку `@@w11m-inbox {...}` в stdout. Трей (Rust) держит зеркало строки, рисует подменю и шлёт команды через CLI `node src/index.js inbox …`; окно настроек — через tauri-команды трея.

**Tech Stack:** Node.js ESM + vitest, commander; Rust Tauri v2 (`CheckMenuItem`, `Submenu`, events); vanilla JS settings page.

**Spec:** `docs/superpowers/specs/2026-12-02-inbox-pause-design.md`

## Global Constraints

- Пауза — одна на все inbox'ы (`claudeWt.telegramInbox` и `claudeWt.inboxes`).
- Пауза **не переживает перезапуск**: ни ключа в YAML, ни файла на диске.
- Сроки в подменю трея: **10, 30, 60, 120, 240** минут; галочка `Paused` — бессрочная пауза.
- Повторная пауза заменяет срок, считая от «сейчас»; бессрочная поверх срочной — бессрочная.
- Команды `inbox-pause`, `inbox-resume`, `inbox-status` — **только http и только локально** (`HTTP_ONLY_COMMANDS` + проверка `isLocalRequest`).
- Строки журнала: `[inbox] paused for <N> min (until HH:MM)`, `[inbox] paused until resumed`, `[inbox] pause expired`, `[inbox] resumed, <N> files queued`.
- Маркер строки трею: `@@w11m-inbox ` + JSON `{"paused":false}` | `{"paused":true}` | `{"paused":true,"until":<epoch ms>,"label":"HH:MM"}`.
- Подписи подменю: `Pause inbox` | `Inbox: paused` | `Inbox: paused until HH:MM`.
- Файл, пришедший во время паузы, не попадает в `processed` до открытия окна.
- `CHANGELOG.md` не править: его собирает git-cliff из коммитов.
- Rust: перед cargo — `. "$HOME/.cargo/env"`; вывод cargo смотреть через `rtk proxy` (хук прячет предупреждения).

## Review Focus

1. Пауза пришла, когда одно окно уже открывается, а в очереди ещё файлы — открывается только текущее, остальные ждут и открываются после снятия (тест в Task 1).
2. Ноутбук проспал срок паузы — первый же проход после пробуждения снимает паузу и открывает накопившееся (тест в Task 1: скачок часов).
3. Файл приехал во время паузы при `settleMs > 0` — после снятия он устаивается и открывается, а не помечается открытым и не теряется (тест в Task 1).
4. Служба упала и поднялась сама посреди паузы — трей и окно настроек показывают «нет паузы», а не застрявшую галочку (стартовая строка `{"paused":false}` в Task 2, сброс зеркала на остановке в Task 4).
5. Клик по галочке в трее или в настройках, когда служба не запущена или CLI не дошёл — галочка не врёт: подменю неактивно, `set_inbox_pause` отвечает ошибкой, галочка возвращается к зеркалу (Task 4, Task 5, ручная проверка).

---

### Task 1: Пауза в наблюдателе входящих

**Files:**
- Modify: `src/mqtt/telegram-inbox.js` (`startInboxes`, `drain`, `tick`, шапка-комментарий)
- Create: `src/claude-wt/inbox-pause-helpers.js` — пока только `clockLabel` (Task 2 дополнит)
- Test: `src/mqtt/telegram-inbox.test.js`

**Interfaces:**
- Produces: `startInboxes({ winMan, log, deps })` — новый `deps.onPause?: (state: PauseState) => void`, зовётся на каждую смену паузы (не на старте). Возвращает дополнительно:
  - `pause(minutes?: number | null): PauseState` — `null`/`undefined` → бессрочно, число → `now() + minutes * 60000`.
  - `resume(): PauseState` — снять; без паузы — no-op без журнала и без `onPause`.
  - `pauseState(): PauseState`.
  - `PauseState = { paused: boolean, until: number | null }` (`until` — epoch ms срочной паузы, иначе `null`).

- [ ] **Step 1: Write the failing tests** (в `describe('pause')`, через существующий `setup()`; для `onPause` расширить `setup` параметром `deps`)

```js
it('does not open files while paused and opens them after resume', async () => {
  const { watcher, opened, pass } = setup();
  watcher.pause();
  fs.writeFileSync(path.join(dir, 'a.md'), 'x');
  await pass(); await pass(); await pass();
  expect(opened).toHaveLength(0);
  const stateFile = path.join(root, 'state', 'telegram-inbox.json');
  if (fs.existsSync(stateFile)) expect(JSON.parse(fs.readFileSync(stateFile, 'utf8')).processed).not.toHaveProperty('a.md');
  watcher.resume();
  await pass(); await pass();
  expect(opened.map(r => r.file)).toEqual(['files/incoming-telegram/a.md']);
});

it('holds the queue: the window being opened finishes, the rest wait', async () => {
  // openInboxSession первого файла ставит паузу изнутри; b.md не открывается до resume
  // ...a.md, b.md готовы на одном проходе
  expect(opened).toHaveLength(1);
  watcher.resume(); await watcher.idle();
  expect(opened).toHaveLength(2);
});

it('timed pause expires on the next tick, even after a clock jump (sleep)', async () => {
  const clock = { t: 0 };
  const { watcher, logged, pass } = setup({ clock });
  watcher.pause(10);
  expect(watcher.pauseState()).toEqual({ paused: true, until: 600000 });
  clock.t = 5 * 3600 * 1000; // проспали
  await pass();
  expect(watcher.pauseState()).toEqual({ paused: false, until: null });
  expect(logged).toContain('[inbox] pause expired');
});

it('a new pause replaces the old one; indefinite wins', () => {
  // pause(10) при t=0, затем при t=60000 pause(30) → until = 60000 + 1800000; затем pause() → until null
});

it('file arriving during pause with settleMs>0 settles and opens after resume', async () => {
  const { watcher, opened, pass } = setup({ inbox: { settleMs: 2000 } });
  watcher.pause();
  fs.writeFileSync(path.join(dir, 'a.md'), 'x');
  await pass(); await pass();
  watcher.resume();
  await pass(); await pass(); await pass(); // clock += 1000 на проход
  expect(opened).toHaveLength(1);
});

it('reports every change through onPause, resume when not paused is silent', () => {
  // onPause получил [{paused:true,until:null}, {paused:false,until:null}]; второй resume() — ничего
});

it('logs pause and resume lines', () => {
  // toContain('[inbox] paused until resumed');
  // some(l => /^\[inbox\] paused for 30 min \(until \d\d:\d\d\)$/.test(l));
  // toContain('[inbox] resumed, 0 files queued');
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run src/mqtt/telegram-inbox.test.js`
Expected: FAIL — `watcher.pause is not a function`.

- [ ] **Step 3: Implement pause in `startInboxes`**

- Состояние `pausedUntil`: `null` | `Infinity` | epoch ms.
- `tick()`: первым делом, если `pausedUntil !== null && now() >= pausedUntil` → лог `[inbox] pause expired` и `resume()`; если всё ещё на паузе → `return 3000` без чтения конфига и каталогов.
- `drain()`: проверка паузы до `queue.shift()` и после `sleep(gapMs)`; на паузе — выйти с `draining = null`, очередь не трогать (`busy` у оставшихся файлов остаётся).
- `resume()`: лог `[inbox] resumed, ${queue.length} files queued`, `onPause`, перезапуск `drain()` (тем же кодом, что в `tickOne`, — вынести в `kick()`), затем `tick()`.
- Время в строке журнала — `clockLabel(ms)` из нового `src/claude-wt/inbox-pause-helpers.js`: локальное `HH:MM` (`new Date(ms).toTimeString().slice(0, 5)`).
- Дописать в шапку файла абзац про паузу: в памяти, не переживает перезапуск, файлы во время паузы не помечаются.

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx vitest run src/mqtt/telegram-inbox.test.js`
Expected: PASS (все прежние тесты тоже).

- [ ] **Step 5: Commit**

```bash
git add src/mqtt/telegram-inbox.js src/mqtt/telegram-inbox.test.js src/claude-wt/inbox-pause-helpers.js
git commit -m "feat(inbox): пауза наблюдателя входящих в памяти службы"
```

---

### Task 2: Команды службы, http-маршруты и строка трею

**Files:**
- Modify: `src/claude-wt/inbox-pause-helpers.js` (из Task 1); Create: `src/claude-wt/inbox-pause-helpers.test.js`
- Create: `src/commands/inbox-commands.js`, `src/commands/inbox-commands.test.js`
- Modify: `src/commands/build.js` (параметр `inboxes`, разворот `inboxCommands`)
- Modify: `src/mqtt/service.js` (`startInboxes` до `createRouter`, `onPause`, стартовая строка, `HTTP_ONLY_COMMANDS`)
- Modify: `src/http-server.js` (`ROUTES`, локальная проверка)
- Test: `src/http-server.test.js`, `src/mqtt/service.test.js`

**Interfaces:**
- Consumes: `startInboxes(...).pause|resume|pauseState` и `deps.onPause` из Task 1.
- Produces (`inbox-pause-helpers.js`):
  - `INBOX_MARKER = '@@w11m-inbox '`
  - `clockLabel(ms: number): string` — локальное `HH:MM` (уже есть с Task 1).
  - `parsePauseMinutes(payload: unknown): { minutes: number | null } | { error: string }` — `undefined`/`null`/`''`/`{}` → `{ minutes: null }`; положительное конечное число, числовая строка или `{ minutes: n }` → `{ minutes: n }`; иначе `{ error: 'minutes must be a positive number up to 10080' }`.
  - `pauseLine(state: PauseState, label = clockLabel): string` — строка по формату из Global Constraints.
- Produces (`inbox-commands.js`): `inboxCommands({ inboxes })` → `{ 'inbox-pause', 'inbox-resume', 'inbox-status' }`; ответ — `PauseState`; ошибка разбора — `{ httpStatus: 400, error }`.
- Produces (http): `POST /inbox/pause` (тело `{ "minutes": 30 }` или `{}`), `POST /inbox/resume`, `POST /inbox/status`; с не-локального адреса — 403 `{ "error": "Forbidden" }`.

- [ ] **Step 1: Write the failing tests**

```js
// inbox-pause-helpers.test.js
expect(parsePauseMinutes(undefined)).toEqual({ minutes: null });
expect(parsePauseMinutes({})).toEqual({ minutes: null });
expect(parsePauseMinutes({ minutes: 30 })).toEqual({ minutes: 30 });
expect(parsePauseMinutes('240')).toEqual({ minutes: 240 });
for (const bad of [0, -5, 'abc', { minutes: 'x' }, NaN, Infinity]) expect(parsePauseMinutes(bad)).toHaveProperty('error');
expect(pauseLine({ paused: false, until: null })).toBe('@@w11m-inbox {"paused":false}');
expect(pauseLine({ paused: true, until: null })).toBe('@@w11m-inbox {"paused":true}');
expect(pauseLine({ paused: true, until: 1000 }, () => '14:30')).toBe('@@w11m-inbox {"paused":true,"until":1000,"label":"14:30"}');

// inbox-commands.test.js — с поддельным inboxes
await cmds['inbox-pause']({ minutes: 10 }); expect(inboxes.pause).toHaveBeenCalledWith(10);
await cmds['inbox-pause']({});              expect(inboxes.pause).toHaveBeenCalledWith(null);
expect(await cmds['inbox-pause']({ minutes: -1 })).toEqual({ httpStatus: 400, error: 'minutes must be a positive number up to 10080' });
expect(await cmds['inbox-status']()).toEqual({ paused: false, until: null });

// http-server.test.js
expect(routeToCommand('/inbox/pause')).toBe('inbox-pause');  // и resume/status
// запрос к /inbox/pause с Host не localhost → 403, router.dispatch не зван

// service.test.js
// стартовая строка: writeLink получил '@@w11m-inbox {"paused":false}'
// HTTP_ONLY_COMMANDS содержит inbox-pause, inbox-resume, inbox-status
// MQTT-команда inbox-pause не доходит до router (как claude-taskbar-release)
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run src/claude-wt/inbox-pause-helpers.test.js src/commands/inbox-commands.test.js src/http-server.test.js src/mqtt/service.test.js`
Expected: FAIL — модулей нет / маршрута нет.

- [ ] **Step 3: Implement**

- Хелперы и `inboxCommands` — по Interfaces.
- `build.js`: `buildCommandMap({ ..., inboxes = null })`, `...(inboxes ? inboxCommands({ inboxes }) : {})`.
- `service.js`: перенести `const inboxes = startInboxes(...)` выше `createRouter(buildCommandMap(...))`, передать `deps: { onPause: (s) => writeLink(pauseLine(s)) }` и `inboxes` в `buildCommandMap`; сразу после создания `writeLink(pauseLine({ paused: false, until: null }))`; `HTTP_ONLY_COMMANDS` += три команды, комментарий — та же причина, что у release (retained на `<base>/#` пережил бы перезапуск).
- `http-server.js`: в `ROUTES` три пути; `LOCAL_ONLY_COMMANDS = new Set([...])` и проверка `isLocalRequest` сразу после `routeToCommand` — 403 до чтения тела.

- [ ] **Step 4: Run tests to verify they pass**

Run: `npm test && npm run lint`
Expected: PASS, lint без ошибок.

- [ ] **Step 5: Commit**

```bash
git add src/claude-wt/inbox-pause-helpers.js src/claude-wt/inbox-pause-helpers.test.js src/commands/inbox-commands.js src/commands/inbox-commands.test.js src/commands/build.js src/mqtt/service.js src/http-server.js src/http-server.test.js src/mqtt/service.test.js
git commit -m "feat(inbox): команды паузы по локальному http и строка состояния трею"
```

---

### Task 3: CLI `inbox pause|resume|status`

**Files:**
- Modify: `src/index.js` (новая группа `inbox`; общий поиск порта с `taskbarCall`)

**Interfaces:**
- Consumes: http-маршруты Task 2.
- Produces: `node src/index.js inbox pause [minutes]`, `node src/index.js inbox resume`, `node src/index.js inbox status` — печатает JSON ответа службы в stdout, код выхода 0 при 2xx, иначе 1; служба недоступна → stderr `[inbox] service is not reachable on port <port>: <why>`, код 1. Трей (Task 4) зовёт ровно эти команды.

- [ ] **Step 1: Implement**

Вынести из `taskbarCall` чтение порта в `servicePort()` (конфиг `httpPort ?? 9722`, сбой конфига → 9722 с сообщением) и использовать в обоих; `inboxCall(route, body)` — POST `http://127.0.0.1:<port>/inbox/<route>`, таймаут 1500 мс. `pause [minutes]` шлёт `{ minutes: Number(minutes) }` или `{}`; проверку числа делает служба (400 → код 1, текст ошибки в stderr).

- [ ] **Step 2: Verify**

Run: `node src/index.js inbox status; echo "exit $?"` (на Linux службы нет)
Expected: `[inbox] service is not reachable on port 9722: ECONNREFUSED`, `exit 1`. `node src/index.js inbox --help` показывает три подкоманды. `npm run lint` — чисто.

- [ ] **Step 3: Commit**

```bash
git add src/index.js
git commit -m "feat(inbox): CLI inbox pause|resume|status"
```

---

### Task 4: Трей — зеркало, подменю, tauri-команды

**Files:**
- Create: `tauri-app/src-tauri/src/inbox_pause.rs` (разбор строки, подписи, тесты)
- Modify: `tauri-app/src-tauri/src/lib.rs` (`mod inbox_pause;`, `AppState`, `TrayMenuItems`, сборка меню, `on_line` службы, путь остановки службы ~стр. 740–760, `on_menu_event`, `generate_handler!`)

**Interfaces:**
- Consumes: строка `@@w11m-inbox` (Task 2), CLI (Task 3).
- Produces (`inbox_pause.rs`):
  - `pub const INBOX_MARKER: &str = "@@w11m-inbox ";`
  - `#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)] pub struct InboxPause { pub paused: bool, pub until: Option<i64>, pub label: Option<String> }`
  - `pub fn parse_line(line: &str) -> Option<InboxPause>` — чужая или битая строка → `None`.
  - `impl InboxPause { pub fn submenu_label(&self) -> String }` — подписи из Global Constraints.
- Produces (`lib.rs`):
  - `AppState.inbox_pause: InboxPause`.
  - `fn apply_inbox_pause(app: &tauri::AppHandle, pause: &InboxPause)` — пишет зеркало, `set_text` подменю, `set_checked`, emit `"inbox-pause-changed"` с `InboxPauseView`.
  - `#[derive(Serialize, Clone)] struct InboxPauseView { running: bool, paused: bool, label: Option<String> }`.
  - `#[tauri::command] fn get_inbox_pause(app) -> InboxPauseView`, `#[tauri::command] fn set_inbox_pause(app, paused: bool) -> Result<(), String>` — служба не запущена → `Err("service is not running")`, иначе `run_node_command(["src/index.js","inbox","pause"|"resume"], ...)`.
  - Menu ids: `inbox_paused` (CheckMenuItem), `inbox_pause_10`, `inbox_pause_30`, `inbox_pause_60`, `inbox_pause_120`, `inbox_pause_240`.

- [ ] **Step 1: Write the failing tests** (`#[cfg(test)]` в `inbox_pause.rs`, по образцу `mqtt_link.rs`)

```rust
assert_eq!(parse_line("@@w11m-inbox {\"paused\":false}"), Some(InboxPause::default()));
assert_eq!(parse_line("@@w11m-inbox {\"paused\":true}").unwrap().submenu_label(), "Inbox: paused");
let p = parse_line("@@w11m-inbox {\"paused\":true,\"until\":1000,\"label\":\"14:30\"}").unwrap();
assert_eq!(p.submenu_label(), "Inbox: paused until 14:30");
assert_eq!(InboxPause::default().submenu_label(), "Pause inbox");
assert_eq!(parse_line("@@w11m-link {\"state\":\"off\"}"), None);
assert_eq!(parse_line("@@w11m-inbox {broken"), None);
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `. "$HOME/.cargo/env" && cd tauri-app/src-tauri && rtk proxy cargo test inbox_pause`
Expected: FAIL — модуля нет.

- [ ] **Step 3: Implement `inbox_pause.rs`, run tests → PASS**

- [ ] **Step 4: Wire into `lib.rs`**

- Подменю `Submenu::with_id_and_items(app, "inbox_menu", "Pause inbox", false, &[&check, &sep, &m10, …])` — неактивно на старте; в `after_tracked` сразу после `&mqtt_toggle_i`.
- `on_line` службы: сначала `mqtt_link::parse_line`, иначе `inbox_pause::parse_line`; та же проверка поколения, затем `apply_inbox_pause`. Возвращать `true` для обеих своих строк.
- Там, где подписи службы переключаются на running/stopped: `inbox.set_enabled(running)`; при `!running` — `apply_inbox_pause(app, &InboxPause::default())` (сброс зеркала, Review Focus 4).
- `on_menu_event`: `inbox_paused` — по зеркалу `paused` → `inbox resume`, иначе `inbox pause`; сразу `set_checked(зеркало.paused)` (CheckMenuItem переключается сам на клике; истину ставит строка службы). `inbox_pause_<N>` → `inbox pause <N>`.
- `get_inbox_pause` / `set_inbox_pause` в `generate_handler!`.

- [ ] **Step 5: Build**

Run: `. "$HOME/.cargo/env" && cd tauri-app/src-tauri && rtk proxy cargo build 2>&1 | tail -20 && rtk proxy cargo test`
Expected: сборка без ошибок и без новых предупреждений, все тесты PASS.

- [ ] **Step 6: Commit**

```bash
git add tauri-app/src-tauri/src/inbox_pause.rs tauri-app/src-tauri/src/lib.rs
git commit -m "feat(tray): подменю паузы входящих"
```

---

### Task 5: Галочка в окне настроек

**Files:**
- Modify: `tauri-app/src/index.html` (группа «Telegram inbox»)
- Modify: `tauri-app/src/settings.js`

**Interfaces:**
- Consumes: `get_inbox_pause`, `set_inbox_pause`, событие `inbox-pause-changed` (Task 4), `InboxPauseView`.

- [ ] **Step 1: Implement**

- `index.html`: в начале группы «Telegram inbox» — `<div class="field checkbox">` с `<input type="checkbox" id="inbox_pause">` **без** `data-cfg`, подпись `Pause all inboxes (until the service restarts)`, `<small id="inbox_pause_note">`.
- `settings.js`: `renderInboxPause(view)` — `checked = view.paused`, `disabled = !view.running`, заметка: `service is not running` | `paused until <label>` | `paused` | пусто. При загрузке — `invoke('get_inbox_pause')`; `window.__TAURI__.event.listen('inbox-pause-changed', e => renderInboxPause(e.payload))`; `change` → `invoke('set_inbox_pause', { paused })`, при ошибке — вернуть галочку по `get_inbox_pause` и показать текст ошибки в заметке. Убедиться, что `save_settings`/сбор `data-cfg` эту галочку не подбирают.

- [ ] **Step 2: Verify**

Run: `rtk proxy cargo build` (в `tauri-app/src-tauri`) — фронт встраивается в сборку; `grep -n 'id="inbox_pause"' tauri-app/src/index.html` — без `data-cfg`.
Expected: сборка без ошибок. Поведение окна — ручная проверка на nb (Task 6).

- [ ] **Step 3: Commit**

```bash
git add tauri-app/src/index.html tauri-app/src/settings.js
git commit -m "feat(settings): галочка паузы входящих"
```

---

### Task 6: Документация, деплой на nb, живая проверка

**Files:**
- Modify: `AGENTS.md` (раздел «Входящие (Telegram, почта)»), `README.md` (`### Telegram inbox`), `docs/TODO.md` (отметить пункт)

- [ ] **Step 1: Docs** — пауза: где включается, сроки, не переживает перезапуск, только локальный http, CLI `inbox pause|resume|status`, маркер `@@w11m-inbox` рядом с описанием `@@w11m-link`. Сверить CLI-справку с README грепом каждой подкоманды.

- [ ] **Step 2: Commit docs** — `git commit -m "docs(inbox): пауза входящих"` (вместе с отметкой в `docs/TODO.md`).

- [ ] **Step 3: Deploy** — `./data/scripts/deploy-pc.sh` (цель nb.popstas.pro). Не на popstas-pc.

- [ ] **Step 4: Live check по ssh** (без синтетического ввода, без кражи фокуса):
  - `ssh nb.popstas.pro` → в `C:\projects\js\windows11-manager`: `node src/index.js inbox status` → `{"ok":true,"paused":false,"until":null}`.
  - `inbox pause 10` → `paused:true`, `until` ≈ +10 мин; лог `data\windows11-manager.log` содержит `[inbox] paused for 10 min (until HH:MM)`.
  - `inbox pause` → `until:null`; `inbox resume` → `[inbox] resumed, 0 files queued`.
  - `inbox pause -1` → код 1, `minutes must be a positive number up to 10080`.
  - `curl -X POST http://<ip nb в сети>:9722/inbox/status` с другого хоста → 403.
  - Пробный файл в папку inbox'а **не** класть без согласия Стаса: он откроет настоящую сессию.

- [ ] **Step 5: Чеклист Стасу (в PR):** подменю трея (подписи, галочка, сроки, неактивно при остановленной службе), галочка в настройках и её синхронизация с треем, накопившиеся пересылки открываются после снятия, перезапуск службы снимает паузу.
