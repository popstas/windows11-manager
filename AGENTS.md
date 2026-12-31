# Developer Guide

This repository contains a Node.js tool for managing window placement on Windows 11 using PowerToys FancyZones and the VirtualDesktop11 utility. The codebase is small, but the main logic is in the **src** folder.

Подробные правила и факты - `claude-wt kb search <что>`, карта - `claude-wt kb toc`; команды нет - читай `docs/rules/` по таблице «Где читать подробности».

## Workflow
- Закончил фичу — до мержа выкати ветку на тестовый стенд. Стенд выбирает `claude-wt deploy claim --stand windows11-manager --branch <ветка>`: первый свободный из minipc, popstas-pc и nb, в ответе `target` и `host`; на minipc и nb затем `TARGET_HOST=<host> BRANCH=<ветка> ./data/scripts/deploy-pc.sh` (скрипт вне git), на popstas-pc этим скриптом не выкатывать (пункт о нём ниже). Заняты все — очередь фоном командой из конца отказа `--stand` (`claim --target ... --wait`; занят экран — это цель соседа, потом `--stand` заново и `release` соседа). То, что на стенде не увидеть (зоны, несколько мониторов, масштаб, доска, MQTT и HA), — сразу `--target nb:windows11-manager`. Здесь проверить можно только тесты и сборку, работает код на той машине.
- nb — рабочий ноутбук Стаса: брать под ветку можно без вопроса, но клики — после 30 с его простоя и с карточкой `claude-wt notify-card`. Ветку там не оставлять: после мержа, при сорванной проверке и пока мерж ждёт ока — `./data/scripts/deploy-pc.sh` (master, цель по умолчанию — `nb.popstas.pro`); перед отложенным мержем снова взять стенд и выкатить ветку, `deploy merge` требует её на цели. Если после мержа ветка стояла на minipc, master выкатить и туда, и на nb.
- popstas-pc исключён из выкаток и правок (решение Стаса 2026-11-15: claude-wt там не используется с октября 2026). Не деплоить туда, не править его конфиг и AutoHotkey, не проверять на нём фичи — пока Стас не скажет иначе. Исключение (Стас 29.12): отдельный стенд в `D:\stand` со своими конфигом и портом; как собрать там ветку и проверить — скилл claude-wt, `popstas-pc.md`. Его рабочие конфиги, AutoHotkey и запущенные программы стенд не трогает.

## Quick reference
- Config (живой, на nb): `C:\Users\popstas\AppData\Roaming\windows-mqtt\windows11-manager.config.yaml` — первый путь в `resolveConfigPath()`; `~/.config/windows11-manager.config.yaml` там не существует
- Ноутбук nb: ssh-хост `nb.popstas.pro` (голое `nb` не резолвится), репо `C:\projects\js\windows11-manager`, конфиг `%APPDATA%\windows-mqtt\windows11-manager.config.yaml`. Лог: `C:\projects\js\windows11-manager\data\windows11-manager.log`
- Конфиги машин не смешивать: правка «на nb» — только конфиг nb. Конфиг правится scp'ом целиком (UTF-8 без BOM), перед заливкой — бэкап `.bak-<дата>` рядом
- FancyZones data: `C:\Users\popstas\AppData\Local\Microsoft\PowerToys\FancyZones\`
- Run placement: `node src/index.js place`
- If placement coordinates are wrong, check `editor-parameters.json` for stale DPI values — a reboot fixes it

## Build commands
- Node CLI: `node src <command>` (place, store, restore, clear, reload, open-default, stats, dashboard, `claude-wt watch|status|restore|clear|windows-clear`)
- Tauri build: `cd tauri-app/src-tauri && . "$HOME/.cargo/env" && cargo build`
- Tests: `npm test` (vitest). Unit tests for placement, windows, store, fancyzones, monitors, geometry, window-match, scale

## Project layout

- **src/index.js** -- command line entry point using `commander`. It wires commands like `place`, `store`, `restore` and `stats` to the functions in `src/*.js`.
- **src/lib/index.js** -- library entry: re-exports the modules that live in `src/` (`placement.js`, `windows.js`, `monitors.js`, `virtual-desktop.js`, etc.).
- **src/commands/** -- handlers of HTTP/MQTT commands (`buildCommandMap`, `createRouter`).
- **src/mqtt/** -- the service process `node src/index.js mqtt`: MQTT client, autoplacer, taskbar, inboxes (Home Assistant export itself is in `src/claude-wt/ha/`).
- **src/claude-wt/** -- window position memory for Claude Code sessions: remembers where the Windows Terminal window of each session sat and puts it back on re-entry, and can restore the whole layout after a crash. See `docs/specs/2026-07-31-claude-wt-design.md`.
- **src/helpers/** -- helper types (TypeScript) used by the main code.
- **examples/** -- small scripts showing how to call the library (e.g. `placeWindows.js`, `swapWindows.js`).
- **config.example.yaml** -- copy this file to `config.yaml` and customise rules for your environment. Without a config file the CLI will fail.
- **vendor/** -- patched copy of [node-window-manager](https://github.com/sentialx/node-window-manager) used by the project.
- **VirtualDesktop11.exe** -- third party utility required for switching desktops and pinning windows. Only works on Windows.
- **skills/** -- agent skills shipped as a plugin for Claude Code and Codex (`setup`, `project-add`). Manifests are `.claude-plugin/` and `.codex-plugin/`; their version is written by `scripts/sync-tauri-version.js` on `npm version`, never by hand. `.claude/skills` is not tracked any more: inside the repo the skills resolve through the installed plugin or a per-machine link.
- **ssh-reconnect/** -- standalone Rust crate (no tauri): the reconnect wrapper around ssh in WezTerm windows. The manager runs the copy in `data/bin/`, falling back to `src/claude-wt/ssh-reconnect.js`; the rules are duplicated in both, change them together.
- **tauri-app/** -- Tauri v2 system tray app that wraps the CLI (place windows, store, restore, autoplacer, MQTT). Runs node commands via the `tauri-plugin-shell` shell plugin. All tray menu logic is in `tauri-app/src-tauri/src/lib.rs`.

## Architecture
- Node.js CLI (`src/index.js`) uses commander, delegates to modules in `src/`
- Pure helper extraction: I/O-heavy modules (placement, windows, store, fancyzones, monitors) extract pure logic into `*-helpers.js` files for unit testing. Tests import from helpers to avoid loading node-window-manager
- Tauri v2 app (`tauri-app/src-tauri/src/lib.rs`) wraps the CLI via `tauri-plugin-shell`
- `run_node_command()` helper in lib.rs for spawning node commands with logging
- Config: copy `config.example.yaml` to `config.yaml` (YAML data, no code); settings in Tauri stored via `tauri-plugin-store`

## Conventions
- Перед правкой области прочитай решения в `docs/adr/`. Видишь новое крупное решение - предложи ADR head или пользователю, сам не пиши
- Tray menu items call node CLI commands via shell plugin, not direct FFI
- Use `get_project_path(app)` to resolve the node project path from settings
- Время в пункте версии трея — `running_stamp()`: позднее из штампа сборки (`WM_BUILD_UNIX`) и последней записи рефлога `<project_path>/.git/logs/HEAD`, считанное один раз на старте. Одна сборка Rust о js-выкатке не знает, поэтому `build_time()` напрямую в подпись не подставлять
- MQTT lifecycle managed in AppState behind Mutex (`mqtt_running`/`mqtt_child`/`mqtt_desired`)

## Key exports (re-exported by `src/lib/index.js`)

- `src/store.js` exports: `storeWindows`, `restoreWindows`, `openWindows`, `openPaths`, `openStore`, `clearWindows`
- `src/config.js` exports: `getConfig`, `reloadConfigs`, `watchAppliedLayouts`, `loadConfigFile`, `resolveConfigPath`, `candidates`
- `src/placement.js` exports: `placeWindows`, `placeWindowByConfig`
- `src/claude-wt/index.js` exports: `startClaudeWt`, `stopClaudeWt`, `claudeWtStatus`, `getClaudeWtConfig`
- `src/claude-wt/restore.js` exports: `restoreClaudeSessions`, `maybeRestoreOnStart`
- `src/claude-wt/inbox.js` exports: `openInboxSession`, `isInboxSessionLive`

## Что держать в синхроне

- Версия: `npm version` синхронизирует `package.json`, `tauri-app/package.json`, `tauri.conf.json`, `Cargo.toml`, `Cargo.lock` и манифесты плагинов и дописывает `CHANGELOG.md` через git-cliff.
- Новый ключ конфига - в `config.example.yaml`; поля YAML-конфига на вкладках claude-wt окна настроек - `src/commands/claude-config-fields.js` и его тест.
- Формат строки `@@w11m-link` - в `src/mqtt/link.js` и `mqtt_link.rs` разом; файл окон - с `tauri-app/src-tauri/tests/fixtures/windows-file.json`.
- Тело `claude-session-open` - с ccfzf-picker: новое поле выкатывают сначала здесь, потом в пикере.
- Новый агент — запись в `src/claude-wt/vendors.js`; `id` = `vendor` ccfzf, маршрут `/claude-wt/<id>-new`, топик `claude-<id>-new` и флаг `ccfzf --<id>-new` выводятся из него — менять вместе с таблицами ccfzf и ccfzf-picker.
- Новая команда, маршрут `/claude-wt/…` или топик - в файле `docs/rules/` по своей теме, в той же PR; работает для всех агентов из `vendors.js` (Claude, Codex, `agy`) или явно отказывает.
- CI: `eslint src/`, `vitest run`, `cargo clippy -- -D warnings`, `cargo test` (cargo - в `tauri-app/src-tauri` и `ssh-reconnect`).

## Как работать

- Решай задачу минимальным полным изменением: сначала переиспользуй существующий код, потом стандартную библиотеку, потом пиши новое. Когда исправление готово и проверено, остановись. Мелкий дефект своей правки (до ~20 строк) чини в этой же PR, а не записывай в хвосты.
- Известный пропуск тестов: `src/claude-wt/bell-lua.test.js` (15 тестов) пропускается без бинарника `lua`. Не трогать и не расследовать.

## Где читать подробности

| Задача касается | Прочитай |
|---|---|
| ревью кода, severity, что не дефект | `docs/rules/review.md` |
| `src/claude-wt/` | `src/claude-wt/AGENTS.md` (там свой индекс тем) |
| доски StreamDock, `src/claude-wt/dock/` | `src/claude-wt/dock/AGENTS.md` |
| дашборда агентов, `src/claude-wt/dashboard/` | `src/claude-wt/dashboard/AGENTS.md` |
| трея, `tauri-app/` | `tauri-app/AGENTS.md` |
| координат FancyZones, DPI, неверной расстановки | `docs/rules/fancyzones-dpi.md` |
| частоты опроса, нагрузки цикла демона | `docs/rules/polling-budget.md` |
| раскладок `claude-place`, зон head и детей, `/claude-wt/zone-rect` | `docs/rules/claude-place.md`, `docs/rules/head-zones.md` |
| карточек-уведомлений, `/claude-wt/notify-card`, скина `rainmeter/` | `docs/rules/notify-card.md` |
| входа на сайт, `/claude-wt/login` | `docs/rules/login-requests.md` |
| входящих, озвучки, Codex-сессий и `claude-agy-new`, местных сессий | `docs/rules/inbox.md`, `say.md`, `codex-sessions.md`, `local-sessions.md` |
| службы `node src/index.js mqtt`: статистика, autoplace, сторож демона | `docs/rules/mqtt-service.md` |
| правки живого конфига на nb, ключей верхнего уровня | `docs/rules/live-config.md` |
| окна, которое переносит «кто-то», второго издателя слотов | `docs/rules/daemon-pitfalls.md` |
| релизов и их заголовков | `docs/rules/releases.md` |
| выкатки без окон, перезапуска приложения с треем, «старой иконки» | `docs/rules/tray-restart.md` |
| первого запуска, примеров | `docs/rules/getting-started.md` |
| решений по области | `docs/adr/` |
