# Developer Guide

This repository contains a Node.js tool for managing window placement on Windows 11 using PowerToys FancyZones and the VirtualDesktop11 utility. The codebase is small, but the main logic is in the **src** folder.

## Для ревьюера

### Что это за проект

Node.js CLI (ESM) и трей на Tauri v2, которые раскладывают окна Windows 11 по правилам конфига: зоны PowerToys FancyZones, виртуальные столы через `VirtualDesktop11.exe`, закрепление. Трей держит дочерние процессы: службу `node src/index.js mqtt` (маршрутизатор команд, http на `httpPort`, MQTT, экспорт в Home Assistant, автопостановщик) и демона `claude-wt watch`, который помнит окна терминалов сессий Claude Code и возвращает их на место. Работает на ноутбуке nb; popstas-pc исключён (CLAUDE.md). Правила для агентов - в CLAUDE.md и разделах ниже.

### Как выглядит настоящая поломка

Почти всё ломается молча: публикация в MQTT ответа не ждёт, окно просто встаёт не туда.
- окно уезжает не на тот монитор или размер: перепутаны два пространства координат FancyZones и DPI (раздел про FancyZones ниже);
- к сессии привязано чужое окно (по заголовку, а не по hwnd), открыта вторая сессия вместо подъёма живой;
- лишнее переключение стола (человек видит оверлей), фокус у окна ребёнка head;
- нагрузка в секундном цикле демона: `getWindows()`, запуск `VirtualDesktop11.exe`, синхронное чтение сетевого диска (раздел «claude-wt polling budget»);
- запись в живой YAML-конфиг теряет комментарии, ключи или CRLF (правка должна быть точечной, `config-scalar-patch.js`);
- служба падает или молча перестаёт публиковать: с ней уходят экспорт в HA, статистика, автопостановщик и сторож демона;
- HA, панель openHASP, доска StreamDock или дашборд показывают неверный статус сессий.

### Радиус поражения

Одна живая машина - nb. Ветку выкатывают на неё `./data/scripts/deploy-pc.sh` до мержа, так что ошибка сразу у Стаса на экране. Живой конфиг (`%APPDATA%\windows-mqtt\windows11-manager.config.yaml`) человек ведёт руками, в нём пароль MQTT. Просьбы шлёт ccfzf-picker (`claude-session-open`, `claude-place`), статус читают Home Assistant, openHASP на shome, StreamDock и дашборд `GET /claude-wt/dashboard`. Список сессий приходит из ccfzf на pc-virt - граница между частями уже не раз приносила баг. Клиентских данных нет.

### Планка severity

- critical - потеря данных: живой конфиг или запомненные слоты окон (`claudeWt.statePath`) испорчены или стёрты; сломан основной путь: раскладка окон, открытие или подъём окна сессии, служба или демон не стартуют.
- major - неверный результат (не то окно, монитор, стол, фокус, статус в HA); сломан второстепенный путь (обои, статистика, озвучка, дашборд); регрессия нагрузки в секундном цикле.
- minor - всё остальное.
- Неточность документации никогда не critical/major.

### Что не дефект

- Зависимости есть и нужны: `commander`, `mqtt`, `yaml`; `vendor/node-window-manager` - пропатченная копия, `VirtualDesktop11.exe` - сторонняя утилита в репозитории.
- Код только под Windows; часть кода в CI (Linux) не исполняется.
- Документы и комментарии - смесь английского и русского, коммиты - conventional с русской темой (`cliff.toml`).
- Деление зон FancyZones на DPI намеренное: его уже раз убирали по теории и вернули после живой проверки.
- Хоткей расстановки по умолчанию `Ctrl+Alt+Win+0` вынужденно; хоткеев tile/cascade здесь нет - их держит пикер.
- Окно ребёнка head никогда не берёт фокус (решение Стаса 04.12).
- `Cargo.lock` держит `tauri` ≥ 2.11 - не откатывать.
- Версию манифестов `.claude-plugin/` и `.codex-plugin/` пишет `scripts/sync-tauri-version.js`, не рука.
- Конфиг - только данные, кода из него не исполняется; без конфига CLI падает (Project layout ниже).

### Что держать в синхроне

- Версия: `npm version` синхронизирует `package.json`, `tauri-app/package.json`, `tauri.conf.json`, `Cargo.toml`, `Cargo.lock` и манифесты плагинов и дописывает `CHANGELOG.md` через git-cliff.
- Новый ключ конфига - в `config.example.yaml`; поля вкладки Claude - `src/commands/claude-config-fields.js` и его тест.
- Формат строки `@@w11m-link` - в `src/mqtt/link.js` и `mqtt_link.rs` разом; файл окон - с `tauri-app/src-tauri/tests/fixtures/windows-file.json`.
- Тело `claude-session-open` - с ccfzf-picker: новое поле выкатывают сначала здесь, потом в пикере.
- CI: `eslint src/`, `vitest run`, `cargo clippy -- -D warnings`, `cargo test`.

## Build commands
- Node CLI: `node src <command>` (place, store, restore, clear, reload, open-default, stats, dashboard, `claude-wt watch|status|restore|clear|windows-clear`)
- Tauri build: `cd tauri-app/src-tauri && . "$HOME/.cargo/env" && cargo build`
- Tests: `npm test` (vitest). Unit tests for placement, windows, store, fancyzones, monitors, geometry, window-match, scale

## Project layout

- **src/index.js** -- command line entry point using `commander`. It wires commands like `place`, `store`, `restore` and `stats` to the functions exported from `src/lib/`.
- **src/lib/** -- directory with modularized logic (`placement.js`, `windows.js`, `monitors.js`, `virtual-desktop.js`, etc.).
- **src/claude-wt/** -- window position memory for Claude Code sessions: remembers where the Windows Terminal window of each session sat and puts it back on re-entry, and can restore the whole layout after a crash. See `docs/specs/2026-07-31-claude-wt-design.md`.
- **src/helpers/** -- helper types (TypeScript) used by the main code.
- **examples/** -- small scripts showing how to call the library (e.g. `placeWindows.js`, `swapWindows.js`).
- **config.example.yaml** -- copy this file to `config.yaml` and customise rules for your environment. Without a config file the CLI will fail.
- **vendor/** -- patched copy of [node-window-manager](https://github.com/sentialx/node-window-manager) used by the project.
- **VirtualDesktop11.exe** -- third party utility required for switching desktops and pinning windows. Only works on Windows.
- **skills/** -- agent skills shipped as a plugin for Claude Code and Codex (`setup`, `project-add`). Manifests are `.claude-plugin/` and `.codex-plugin/`; their version is written by `scripts/sync-tauri-version.js` on `npm version`, never by hand. `.claude/skills` is not tracked any more: inside the repo the skills resolve through the installed plugin or a per-machine link.
- **tauri-app/** -- Tauri v2 system tray app that wraps the CLI (place windows, store, restore, autoplacer, MQTT). Runs node commands via the `tauri-plugin-shell` shell plugin. All tray menu logic is in `tauri-app/src-tauri/src/lib.rs`.

## Architecture
- Node.js CLI (`src/index.js`) uses commander, delegates to `src/lib/` modules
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

## Tauri app architecture

- **lib.rs** -- main entry point: tray menu, event handlers, settings, MQTT child-process lifecycle.
- **children.rs** -- child-process supervision shared by all three Node children (`ChildKind::{Mqtt,ClaudeWt,Autoplacer}`): reads each child's stdout/stderr into the `log` facade (so it lands in `data/windows11-manager.log` next to the rest of the app log -- check there first when a child looks like it's doing nothing), and computes the exponential restart backoff (`next_restart_attempt`, `restart_delay_secs`: 2s doubling to a 60s ceiling, reset to 1 after 60s of healthy uptime).
- **logging.rs** -- file logging with `fern`.
- The service process is not a Rust module here: `node src/index.js mqtt` (`src/mqtt/service.js`) runs as a child process spawned from `lib.rs`, and the tray shows `Service: running/stopped` (`mqtt_status`/`mqtt_toggle` item ids -- unchanged since the child predates the http side) from that process's presence, not from a connection state -- `on_child_exit()` flips it the moment the process actually dies, not just on manual toggle. Connection state lives in a separate disabled item right under it, `MQTT: connected / disconnected — <reason> / not configured / service stopped` (`mqtt_link` id, `tauri-app/src-tauri/src/mqtt_link.rs`): the service reports link transitions as a stdout line `@@w11m-link {"state":…,"reason":…}` (`src/mqtt/link.js`, written only on change; `reconnect` is deliberately ignored so a wrong password does not flicker), `pump_output()` hands every stdout line to an `on_line` callback first and keeps marker lines out of the log, and `apply_mqtt_link()` sets the item, the tooltip and a red-dot badge on the tray icon (drawn at startup from `default_window_icon()` pixels, only for `disconnected`; a crashed service awaiting restart counts as disconnected, a service stopped from the tray does not). Change the line format in both files at once. It is no longer "the MQTT process" despite the name: the command router (`src/commands/router.js`), the http listener (`src/http-server.js`, `config.httpPort` -- top-level key, default 9722, same "top-level not nested under `claudeWt`" family as `placeWindowOnOpen`/`notifyPlaced`/`publishStats`) and the two pollers that do not need a broker (the autoplacer, the claude-wt daemon watchdog) all start unconditionally now; only the mqtt client, LWT, the Home Assistant export and stats attach when a broker is configured (`W11M_MQTT_HOST`/`W11M_MQTT_BASE`). The standalone `http-server` CLI subcommand that used to run this listener alone, with a slots stub live even when a broker was up, is gone -- `startHttpServer` is called from inside `startService` instead, sharing the real `haExport` so `claude-focus-slot` never sees a stub while a broker is connected. The old `mqtt.rs` (rumqttc client) and `ws_server.rs` (WebSocket bridge to node) are gone -- so is `src/ws-client.js` on the node side.
- `setup()` auto-starts the claude-wt daemon (`claude_wt_enabled` setting, defaults `true`) and MQTT (`mqtt_enabled`, if the user has it checked) at launch, the same way the tray toggles do. **The claude-wt daemon and the MQTT service are both resurrected automatically** if they exit (crashed or killed, backoff above) -- the autoplacer is not. MQTT earned this once it stopped being just an MQTT client: the same child now carries the Home Assistant export, the window statistics, the autoplacer and the claude-wt watchdog, so an unnoticed exit takes out half the supervision of the machine. Each child has its own `*_desired` flag and its own attempt counter (`claude_wt_desired`/`mqtt_desired`); stopping either from the tray -- and the app-exit path -- clears the flag first, so the supervisor does not fight a deliberate stop.
- Use `run_node_command(app, &[args], "Label")` helper to spawn node CLI commands from Rust with logging.
- **`tray_windows.rs` — список отслеживаемых окон claude-wt в меню.** Строка-итог (`3 windows tracked`) стоит под пунктом демона, под ней — неактивные подписи `заголовок · терминал`. Данные не считаются здесь заново: демон и так публикует файл окон (`claudeWt.windowsFile`), и фоновая задача перечитывает его раз в `TRACKED_TICK_SECS` секунд. Путь к файлу спрашивается у node (`claude-wt windows-path`) — YAML Rust не разбирает, как и в случае с `tileZones`; «Reload Configs» взводит `path_dirty`, и путь спрашивается заново. Файл старше `MAX_AGE_SECS` (сердцебиение демона — 30 с) и файл чужой машины (сверка с `COMPUTERNAME`) списка не дают: первое отличает мёртвого демона от неизменившегося расклада, второе бережёт от общего сетевого диска. Длина списка меняется, а `set_text` умеет только переписать готовый пункт — поэтому строки вставляются и убираются на ходу (`Menu::insert`/`Menu::remove`), а позиция вставки считается длиной первой половины списка пунктов, не написана числом. Чистая часть (подписи, обрезка по символам, отбор) покрыта тестами; `tests/fixtures/windows-file.json` снят с живого `buildWindowsFile` и стережёт стык двух сторон — иначе разъехавшийся формат обеднил бы список молча.
- Settings stored via `tauri-plugin-store` in `settings.json` (project_path, MQTT config, etc.).
- **Окно настроек разбито на вкладки** — General / Hotkeys / Claude / MQTT / Log (`tauri-app/src/index.html`). Разметка одна на все: `data-tab` стоит и на кнопке, и на её странице, показ переключает один класс. Идентификаторы полей от разбиения не менялись — `settings.js` читает и пишет их по-прежнему по `getElementById`, и вкладки его чтения/сохранения не касаются вовсе. **Log — единственная вкладка без полей**: она показывает хвост `data/windows11-manager.log` (команда `read_log` → `logging::read_tail`, последние 256 КБ и 500 строк — файл не ротируется и читать его целиком раз в две секунды незачем). Опрос идёт, только пока вкладка открыта, и не трогает узел, когда текст не изменился: перезапись сбивала бы выделение и прокрутку, а лог читают, выделяя строки. Пункт трея «Open Log Location» рядом остаётся — он для разбора лога целиком. **Кнопка «Open config» рядом с Save** (видна на всех вкладках) открывает живой YAML-конфиг в программе по умолчанию: `open_config` → `claude-wt config open` → `src/commands/open-config.js`. Путь выбирает `resolveConfigPath()` (тот же файл, что читает служба), открывает `rundll32 url.dll,FileProtocolHandler <путь>` без шелла, а если для расширения нет ассоциации (на nb её для `.yaml` нет; проверка `reg query` UserChoice и `HKCR\<ext>`) — `notepad.exe <путь>`, иначе вышел бы диалог «Чем открыть». `claude-wt config open --dry-run` печатает `{method:"associated"|"notepad",path}` и ничего не запускает. Форму кнопка не сохраняет. **Вкладка Claude — единственная, чьи поля правят не `tauri-plugin-store`, а живой YAML-конфиг node-части** (`claudeWt.*` плюс слоты панели из корневого `homeassistant.*`; список — `src/commands/claude-config-fields.js`). Ходят они мимо `get_settings`/`save_settings`, своими вызовами `get_claude_config`/`save_claude_config` — тем же приёмом, что сосед `tile_zones`: YAML Rust не разбирает вовсе, поэтому и чтение, и запись идут node-командой (`claude-wt config get|set <json>`), а Rust только передаёт JSON и доносит отказ до статуса окна. Правка **хирургическая**, по диапазону символов узла (`config-scalar-patch.js`), а не пересборкой документа: конфиг человек ведёт руками, он весь в комментариях, и `yaml.stringify` переразбирает флоу-массивы, фолдед-скаляры, положение комментариев и CRLF заодно (та же история, что у `tile-zones-patch.js`, — там это поймало восемь мест). Записываются **только изменённые** поля, и сравниваются при этом ДЕЙСТВУЮЩИЕ значения (незаданный ключ = умолчание из `CLAUDE_WT_DEFAULTS`), а не то, что видно в поле: иначе нетронутая форма либо дописывала бы в конфиг десяток умолчаний, либо стирала бы записанный руками ключ, чьё значение совпало с умолчанием. Пустое поле значит «убрать ключ», а не «записать пустую строку»: `mergeClaudeWtConfig` кладёт конфиг поверх умолчаний, и `terminal: ''` затёр бы `wt` пустотой. Показаны только скаляры — структуры (`projects`, `terminals`, `launch`, `launchNew`, `restore`, `snapshots`, `headZones`) остаются в YAML, `tileZones` держит своё поле и свой патчер. Поле с выбором (`homeassistant.sessionsSort`, `claudeWt.childPlacement`) — `select` с пустым «по умолчанию» и ровно значениями `choices`; разметку со списком полей сверяет `claude-config-fields.test.js`. Под селектом `claudeWt.childPlacement` — описание и мини-схема режима: статичные блоки `data-placement-help="<режим>"` в разметке, видимый выбирает `tauri-app/src/placement-help.js` (без `window`, его гоняет vitest); тексты — дословно из спеки 2026-11-12, и тест их сверяет. Галка `claudeWt.enabled` на этой вкладке — НЕ та же, что `claude_wt_enabled` строкой выше: первая рубильник в конфиге (демон откажется стартовать), вторая — автозапуск демона треем.
- **Адрес брокера — голое имя, `mqtt://имя[:порт]` или `mqtts://имя[:порт]`, и правило это одно на три программы** (пикер, windows11-manager, windows-mqtt). Разбирает его `parseMqttHost` в `src/mqtt/client.js`: TLS включает только `mqtts`, порт — из адреса > `W11M_MQTT_PORT` > умолчание схемы (1883 / 8883), непонятая форма (чужая схема, логин в адресе, путь, негодный порт) — брокер не настроен, с причиной в логе службы. Ловушка трея: `W11M_MQTT_PORT` он шлёт **всегда**, по умолчанию 1883, так что `mqtts://host` без порта уйдёт TLS-ом на открытый 1883 — порт пишется в адрес (`mqtts://host:8883`). `mqtt_ca` (`W11M_MQTT_CA`) — PEM-корень, которому одному и доверять, только для `mqtts`; пусто — набор Mozilla из Node, нечитаемый файл — брокер не настроен, а не откат к общим корням.
- Глобальный хоткей разовой расстановки — настройка `place_hotkey` (умолчание `Ctrl+Alt+Win+0`), а не константа в коде. Умолчание с `Alt` вынужденно: `Win`+цифра оболочка Windows резервирует под панель задач во всех сочетаниях (`Win+N`, `Win+Shift+N`, `Win+Ctrl+N`, `Win+Ctrl+Shift+N`), и `RegisterHotKey` отдаёт на них `ERROR_HOTKEY_ALREADY_REGISTERED` — проверять кандидатов надо на живой машине, из интерактивной сессии (из ssh всё падает с 1459, «требуется интерактивная window station»). `normalize_hotkey()` переводит `Win`/`Windows`/`Meta` в `Super`: список модификаторов у `global-hotkey` закрытый, и `Win` там нет — без перевода строка не разбирается вовсе. Пустое значение выключает хоткей. Смена в настройках снимает прежнюю регистрацию и вешает новую без перезапуска; занятую другим приложением комбинацию занять нельзя, и это видно только строкой `warn` в логе.
- **Глобального хоткея у раскладок claude-place здесь нет — он у пикера.** Прежние `tile_hotkey` (`Ctrl+Win+F10`) и `cascade_hotkey` (`Ctrl+Win+F11`) убраны вместе с регистрацией: нажатие звало `claude-wt place <mode>` **без `ids`**, то есть окна вставали порядком этой машины (`homeassistant.sessionsSort`), а не тем, который человек видит в списке. Порядок знает только тот, кто список показывает, — клавишу держит [ccfzf-picker](https://github.com/popstas/ccfzf-picker), ключ `tileHotkey` в его `config.yaml`, умолчание то же `Ctrl+Win+F10`. Просьба приходит сюда обычным `claude-place`, уже с порядком; пункты трея и CLI работают как работали. Заводить хоткей обратно — значит отбирать комбинацию у пикера: держит её один процесс, и второй получит отказ. Каскад глобальной клавиши не имеет теперь нигде.
- **Экран для нового окна сессии называет пикер — точкой курсора в теле `claude-session-open`.** Поле `cursor: {x, y}` необязательное; нет его — окно встаёт туда, куда его поставил терминал, ровно как было. Точка, а не номер монитора, и это не небрежность: нумераций экранов здесь три сразу (своя в `monitors`/`monitorsSize`, hMonitor и порядок FancyZones — `claude-layout.js` про их несовпадение предупреждает отдельно), и договориться с чужим репозиторием о какой-то одной значило бы завести расхождение, невидимое ниоткуда: просьба уходит, окно встаёт не на тот экран, а ответа у публикации в MQTT нет. Точку в монитор переводит `getMonitorByPoint` — тот же, каким это делают раскладки. Просеивается она на входе (`parseCursorPoint`): тело пишет другая машина, а мусор доехал бы до `setBounds`. **С курсором своё окно опознаётся по hwnd, а не по заголовку.** Обычная дорога ждёт окно по заголовку (`findOpenTerminalByTitle`), и это верно, когда за ним стоит слот. Но заголовок новой сессии ставит `claude -n` уже на той стороне ssh, и пятнадцати секунд ожидания хватает не всегда: замерено на popstas-pc 2026-08-20 — `window:not-found +15418ms` при том, что новый hwnd появился через три секунды (его тут же подобрал автопостановщик). Просьба про курсор от этого не срабатывала вовсе, и выглядело это невключённой галкой в пикере. Поэтому при заданном `cursor` `openClaudeProject` идёт тем же хвостом, что и `resumeClaudeSession`: снимает список окон до запуска и ждёт тот, которого не было. Ставит окно `cursorRule` + `placeSpawnedWindow`/`placeAtCursor` в `claude-wt/project.js`, **посередине** названного экрана — угол занят прошлым терминалом, и стопка окон друг на друге читается как «ничего не открылось». **Курсор главнее слота:** слот помнит, где окно стояло когда-то, курсор говорит, куда человек просит сейчас; размер при этом остаётся от слота, если тот есть. Ветки подъёма уже открытого окна поле не касается вовсе — просьба про новые окна. Со стороны пикера это галка `openOnActiveDisplay` (`ccfzf-picker`), и на маке она не работает: терминал там открывает сам пикер, а `macos-windows-manager` просьб об открытии не принимает. Рабочая область переводится в пространство окна через `toWindowSpace` — как у раскладок; без перевода окно на мониторе с масштабом уехало бы к соседу (см. раздел про FancyZones и DPI ниже). **Непроверенным остаётся одно: в каком пространстве приезжает сама точка.** Пикер на Tauri считает её `GetCursorPos` в процессе с per-monitor DPI awareness, то есть в настоящих физических пикселях, а `Monitor.getBounds()` здесь отдаёт числа, похожие на виртуализованные системным масштабом (пример MSI в разделе ниже). Совпадают эти пространства или различаются на системный масштаб — решается только живой проверкой на popstas-pc с двумя мониторами: открыть сессию с курсором на неглавном экране и сверить строку `[claude-wt] cursor X,Y -> {...}` в журнале с тем, куда встало окно. Не «чинить» это вслепую — на том же месте уже дважды ломали расстановку правкой по теории.
- **Окно, поставленное по курсору на неглавном экране, закрывается от автоматики — пометкой в файле.** `src/no-autoplace.js`: hwnd → срок годности, файл рядом с `claudeWt.statePath`. Иначе окно прыгало бы через секунду после открытия, и виновных двое, **в разных процессах**: автопостановщик (`placeNewWindowIds` в `placement.js`, процесс службы MQTT, тикает раз в 1500 мс с задержкой ещё в секунду — то есть приходит после нас) применяет правило из `config.windows`, подобранное по заголовку или пути, а демон `claude-wt watch` — отдельный процесс — при первой привязке окна к знакомой сессии тащит его в запомненные границы (`tracker-helpers.js`). Общей памяти у них нет, канала между ними нет, отсюда файл. **Демон помеченное окно не просто пропускает, а переписывает слот его сегодняшним местом** — только пропуск был бы полумерой: пометка живёт минуту, слот вечно, и по истечении срока окно уехало бы туда же, откуда его спасали. У свёрнутого окна слот не трогается: `x = -32000` стало бы памятью ни о чём. **Срок годности обязателен** — ключ здесь hwnd, а Windows их переиспользует; вечная запись однажды досталась бы чужому окну, и то перестало бы расставляться без всякой причины. **Ветку восстановления просьба отменяет целиком, а не хвостом.** Живой случай 2026-08-20: Ctrl+Enter в пикере, а окно всё равно уезжало на прежнее место и на прежний стол, уводя туда и человека. Дорога знакомой сессии с закрытым окном (`focusOrRestore` → `restoreClaudeSessions`) курсора не получает вовсе и **тем и занимается**, что возвращает окно в запомненные границы: `rule.desktop = item.desktop`, следом `restoreFollowDesktop` переключает человека на тот стол. Пометка «не расставлять» ей не мешает ничем — ставит её дорога курсора, которой здесь нет. Поэтому при `noAutoplace: true` закрытая сессия поднимается дорогой resume (`resumeClaudeSession`), той же, какой открываются сессии без слота: тот же шаблон `claudeWt.launch`, тот же профиль по каталогу, но место называет курсор. У живого окна ветка не меняется — подъём не открытие, ставить нечего. Галку `openOnActiveDisplay` это не трогает: она про все открытия сразу, и молчаливое «на активном экране, кроме восстановленных» у неё остаётся — отдельный вопрос. **Поводов у пометки два.** Неглавный экран — на главном правила и слоты делают ровно то, чего от них ждут, и выключенная там расстановка читалась бы как поломка конфига; отсутствие `isPrimary` у монитора читается как «главный» — лишняя пометка хуже недостающей. И прямая просьба пикера — ключ `noAutoplace: true` в теле `claude-session-open` (Ctrl+Enter или Ctrl+клик по строке списка): она экрана не спрашивает вовсе, потому что галка «на активном экране» отвечает на вопрос «как открывать всегда», а модификатор — «как открыть вот эту». Едет ключ **внутри точки курсора** (`parseCursorPoint` кладёт его в неё, `cursorRule` перекладывает в `pinned`, решает `placeByCursor`): без точки просьба не значила бы ничего — пометку ставит та же дорога, какой ставится окно по курсору, — а врозь эти два поля пришлось бы тащить через шесть чужих сигнатур подряд, где забытая молчала бы. Пикер прежней версии ключа не шлёт, и это читается как «расставляй как обычно»; **выкатывать надо менеджер раньше пикера** — незнакомый ключ здесь пропускается молча, и окно, встав под курсором, через секунду уедет в слот.
- **Меню трея требует `tauri` ≥ 2.11 (`tray-icon` ≥ 0.24).** Не откатывать `Cargo.lock` ниже. На `tray-icon` 0.21.x меню открывалось по НАЖАТИЮ (`WM_RBUTTONDOWN`), а не по отпусканию. `TrackPopupMenu` — модальный вызов со своим циклом сообщений: войдя в него на нажатии, приложение съедает последующий `WM_RBUTTONUP`, и explorer, всё ещё отслеживающий жест над своей кнопкой области уведомлений, показывает поверх СОБСТВЕННОЕ меню значка — два меню разом. Это гонка, поэтому воспроизводится через раз, а не всегда. Там же не постился `PostMessageW(hwnd, WM_NULL, 0, 0)` после `TrackPopupMenu` — документированный Microsoft приём для меню значков области уведомлений (KB «Menus for Notification Icons Do Not Work Correctly»); без него меню не гаснет по клику мимо и остаётся висеть поверх панели задач. Оба симптома чинятся одним обновлением, правок кода не требуют: `menu_on_right_click` в 0.24 по умолчанию `true`. Обычный `cargo update -p tauri` версию НЕ поднимет (2.11 требует `tauri-build` 2.6, а обновление одного пакета соседний не тянет) — нужен `cargo update -p tauri --precise 2.11.5`. Эталон, на котором это впервые заработало, — [ccfzf-picker](https://github.com/popstas/ccfzf-picker).
- Build: `cd tauri-app/src-tauri && . "$HOME/.cargo/env" && cargo build`.

## FancyZones coordinate system & DPI gotchas

Two different coordinate spaces meet in this project, and mixing them up is a
recurring source of bugs (see git history around 2026-08-18: a commit removed
the DPI division below on the wrong theory that both spaces were the same —
verified wrong by a live check on a scaled monitor, and reverted):

Source of truth for this section: the vendored library itself,
`vendor/node-window-manager/src/classes/window.ts` (`getBounds()`/
`setBounds()`, ~lines 22-56) and `vendor/node-window-manager/src/classes/
monitor.ts` (~lines 17-23). Describe the mechanism from that code, not from
reasoning about it — a wrong retelling of this exact mechanism has broken
placement twice in one day.

- **`Monitor.getBounds()` / `Monitor.getWorkArea()`** return whatever the OS
  addon hands back, **unmodified** — no division, no multiplication
  (`monitor.ts`). Example from popstas-pc: the MSI monitor,
  `getScaleFactor() === 1.25`, `getWorkArea()` returns `2893x1728`.
- **`Window.getBounds()` / `Window.setBounds()`** live in a different space:
  the wrapper itself **divides** the raw bounds by
  `this.getMonitor().getScaleFactor()` inside `getBounds()`, and
  **multiplies** back inside `setBounds()` (`window.ts`). This is wrapper
  arithmetic, not an OS-level "physical vs logical" distinction — it happens
  in this JS/TS code, using the scale of the monitor the window currently
  sits on. On the same MSI monitor, a window's bounds live in `2314x1382`
  (`2893/1.25`, `1728/1.25`, rounded).
- **FancyZones' `editor-parameters.json`** (`monitor-width`/`-height`,
  `work-area-width`/`-height`, `left-coordinate`/`top-coordinate`) and
  `custom-layouts.json` zone coordinates come from the same space as
  `Monitor.getBounds()`/`getWorkArea()` above — unmodified monitor values, not
  the `Window` space. `src/monitors-helpers.js` documents the config side of
  this: numbers written into `windows11-manager.config.yaml` are the ones a
  human reads off the OS (e.g. "4K at 125% looks like 3072x1728"), which is
  why `matchMonitorBySize()` multiplies `m.bounds` by `getScaleFactor()` when
  matching. Any code that takes a rectangle out of monitor/zone space and
  feeds it to `setBounds()` (or vice versa) must divide (or multiply) by the
  target window's monitor scale factor to cross between the two spaces. Two
  call sites do this today:
  - `calcFancyZonePos` (`src/fancyzones-helpers.js`), fed `scaleFactor`
    computed in `fancyZonesToPos()` (`src/fancyzones.js`) from the zone's
    monitor `dpi`.
  - `layoutWorkArea()` (`src/claude-layout.js`), via `toWindowSpace()`
    (`src/claude-layout-helpers.js`), which divides `mon.getWorkArea()` by
    `mon.getScaleFactor()` before handing it to `tileGrid()`/`cascade()` —
    without this, windows on a scaled monitor were sized in monitor pixels
    and spilled onto the neighboring monitor below.

**Possible trap on a non-primary monitor (hypothesis, not confirmed — don't
blind-fix it):** it was suspected that `calcFancyZonePos` divides a
non-primary monitor's zone by that monitor's own DPI while Windows'
DPI-unaware virtualization might scale the *entire* virtual desktop by the
**primary** monitor's factor instead, which would overshoot a zone on any
other monitor by roughly `left-coordinate × (1 − 1/primaryScale)` px. This is
*not* what the vendored code shows: `Window.getBounds()`/`setBounds()` always
use `this.getMonitor().getScaleFactor()` — the scale of the monitor the
window is *on*, not the primary monitor's. So this specific mechanism doesn't
follow from the code as written, and it has not been confirmed live either.
Treat it as unverified until checked on the actual iiyama+MSI setup (compare
a zone's expected vs actual landing position on the non-primary monitor). Do
not "fix" this without that check — the user's config has accumulated
`monitorsOffset` corrections over the years that may already compensate for
whatever the real behavior turns out to be.

**Confirmed inter-monitor trap:** `Window.setBounds()` reads the scale factor
of the monitor the window is *currently on* before the move, not the monitor
it's moving to (`window.ts` — `getMonitor()` is called fresh inside
`setBounds()`, but that still reflects the window's position at call time).
Moving a window across monitors with different scale factors in one
`setBounds()` call therefore uses the wrong factor. `src/placement.js`
(~lines 98-108) works around exactly this: after the first `setBounds()`, it
re-reads the window's new monitor scale, and if it changed, calls
`adjustBoundsForScale()` and `setBounds()` again to correct for the
mismatch.

### Known issues
- **Stale FZ data**: `editor-parameters.json` is only refreshed when the FancyZones editor is opened (Win+Shift+`) or after a **full system reboot**. Simply restarting PowerToys does NOT regenerate it. Stale data can have wrong DPI (192 vs 96) and wrong coordinates
- **Duplicate monitor matching**: `getMonitor()` in monitors.js matches by logical resolution. Two monitors with same logical size (e.g., both 1920x1200 — one native, one scaled from 3840x2400) return the same physical monitor. Visible as duplicate IDs in `mons` output
- **Verify with MultiMonitorTool**: Use it to see actual logical coordinates Windows is using — these are the ground truth for setBounds()

### Debugging placement
- `node src/index.js place` — run placement, logs show `from` → `to` for each window
- `debug: true` in config enables verbose logging to `data/windows11-manager.log`
- Config loaded from, first hit wins: `%APPDATA%\windows-mqtt\windows11-manager.config.yaml`, `%APPDATA%\windows11-manager\config.yaml`, `~/.config/windows11-manager.config.yaml`, `./windows11-manager.config.yaml`, `<repo>/config.yaml`
- `node src/index.js config-dump [path] [--json]` prints the parsed config, `config-verify <a> <b>` lists the paths where two configs differ (exit 1 on a difference)

## Key lib exports (src/lib/)

- `src/store.js` exports: `storeWindows`, `restoreWindows`, `openWindows`, `openPaths`, `openStore`, `clearWindows`
- `src/config.js` exports: `getConfig`, `reloadConfigs`, `watchAppliedLayouts`, `loadConfigFile`, `resolveConfigPath`, `candidates`
- `src/placement.js` exports: `placeWindows`, `placeWindowByConfig`
- `src/claude-wt/index.js` exports: `startClaudeWt`, `stopClaudeWt`, `claudeWtStatus`, `getClaudeWtConfig`
- `src/claude-wt/restore.js` exports: `restoreClaudeSessions`, `maybeRestoreOnStart`
- `src/claude-wt/inbox.js` exports: `openInboxSession`, `isInboxSessionLive`

## claude-wt: связка четырёх мест

Список сессий собирается не только здесь. Хуки агента живут на pc-virt (`V:`),
пикер — в отдельном проекте `ccfzf-picker`, MQTT-клиент и экспорт в Home
Assistant переехали сюда же (`src/mqtt/`, `src/claude-wt/ha/`) и работают своим
процессом, `node src/index.js mqtt`, который поднимает трей; конфиг панели
openHASP — на shome (`R:`). Состояние течёт в одну сторону, нажатия — в
обратную, и каждая граница между частями уже приносила по багу.

Карта, потоки и измеренные ограничения: скилл `claude-wt`
(`~/.claude/skills/claude-wt/`). Своей копии в репозитории больше нет —
она разошлась с общей и слита в неё; правится только общая.
Читать перед правками в `src/claude-wt/`, в `ccfzf-picker` или в конфиге панели —
там же собраны грабли, которые невозможно вывести из кода одного репозитория
(вранье `mtime` по SMB, обрезка шаблонов в Home Assistant, отсутствие отступов у
кнопок openHASP).

**Дашборд агентов — там же.** `GET /claude-wt/dashboard` отдаёт готовый HTML
(`src/claude-wt/dashboard/`): живые сессии деревом по `headId`, блоки цвета статуса
доски (дети непрочитанными не бывают: их вопрос виден только меткой `?`), кольцо
контекста с `?`/`>`; `meta refresh` 10 с; JS только для Wake Lock (на смотрящем
Chrome нужен флаг `#unsafely-treat-insecure-origin-as-secure`). Подключается всегда,
от блока `streamdock` не зависит; цвета, метки и правило `childrenActiveFor` — с доски.
Погашенные сессии (решение head 06.12, как строка `stale` пикера): молчит
`claudeWt.dashboard.staleHours` часов и дольше (умолчание 2, `lastActivity`) или
окно свёрнуто — класс `dimmed`, вся карточка на 0.3 (решение Стаса 06.12,
`dashboard/dimmed.js`). Выключателя, как `stale.enabled` у пикера, нет.
Свёрнутость — поле `minimized` списка сессий, по живым bounds окна в
`openSessionMap` (bounds слота у свёрнутого окна прежние). `opacity` на самой
карточке не ставить: погашенный ребёнок просвечивал бы цветом яркого родителя
(серый idle выглядел зелёным), яркий ребёнок гас бы с погашенным head. Поэтому
фон — цвет статуса, заранее смешанный с фоном страницы, а 0.3 — у своих шапки,
буквы, рамки и тени: на вид вся карточка на 0.3. Погашенное — в
конец своего уровня (решение Стаса 06.12, `dimmedLast` в `dashboard/tree.js`):
корни и дети одного родителя, порядок внутри групп прежний; узел уходит, только
если погашено всё его поддерево — head с ярким потомком на любой глубине стоит на месте.

**Codex-сессии шины — строки дампа с `vendor: "codex"`** (план «Codex в
связке claude-wt», 02.12). Окно codex привязывается обычным путём, по
заголовку = имени в шине (`indexSessions`, `stripTitleDecoration`). Файла хука у
codex нет: ccfzf кладёт в строку дампа компактное `agent: {state, summary,
turnAt, contextPct}`, `indexVendors` собирает его в `vendors` кэша дампа, а
`withVendorAgents` ставит запись туда, где `<id>.state.json` нет (список
сессий, HA и плата, кнопки панели задач, отметка «непросмотрено»). Файл хука,
если он есть, главнее. Строка списка codex несёт `vendor: 'codex'`, у Claude
ключа нет. В HA атрибут `vendor` — `claude` или `codex`, у пустого слота пусто.
На плате перед заголовком codex стоит метка `cx:` (`VENDOR_LABEL` в
`ha/entities.js`): `> cx:bus-smoke-codex`.
Codex-ребёнок head опознаётся по дампу: строка `vendor: "codex"` с `headId`
(`codexChildIds`, `claudeWtCodexChildIds`). Файл в каталоге `children` назван
spawn-id, а окно codex привязано к `agentId`, поэтому по именам файлов его не
найти. Эти id дополняют каталог в `child-ids.js` (доска `hideChildren`, кнопки
панели задач) и в `bell-children.js` (звонок детей); набор детей Claude прежний.
«Открыть в codex» пикера — своя команда `claude-codex-new` (http
`/claude-wt/codex-new`, MQTT `<base>/claude-codex-new`), тело `{cwd, cursor?,
noAutoplace?}`; тело и поведение `claude-session-open` не менялись. Окно
открывает `openCodexInDir` (`project.js`) шаблоном `codexLaunch`: свой
`claudeWt.launchCodex`, иначе `launch` с `ccfzf --session {id}` →
`ccfzf --codex-new '{cwd}'`. `cwd` — абсолютный путь ssh-стороны, без `;` и
управляющих символов (`codexCwdProblem`). Повтор той же просьбы в 10 с —
`pending`. Обёртки переподключения у такого окна нет: id нового codex менеджер
не знает.

**Доска StreamDock висит на том же слушателе.** `GET /claude-wt/slot/<n>.svg`
отдаёт картинку кнопки 128×128 (`src/claude-wt/dock/`), `POST
/claude-wt/slot/<n>/press` поднимает окно сессии этого слота. Слоты строит тот
же `buildSlots`, что и экспорт в Home Assistant, но снимок свой: тик экспорта
заводится по подключению к брокеру, а доске брокер не нужен. Гейт — ключ
`streamdock` **верхнего уровня** конфига; блока нет — этих путей нет.
Дочерних сессий head в слотах доски нет, даже если head закрыт (на панели
openHASP они есть); выключает это `streamdock.hideChildren: false`. Кто ребёнок — правило звонка детей (`childSessionIds`),
доска берёт список каталога `children` из памяти раз в 15 с
(`src/claude-wt/child-ids.js`), а сам каталог фон читает раз в 5 с.
В тихих режимах звонка (`off` и `no children`, флаги `.wezterm-bell-off` /
`.wezterm-bell-children-off`, `childrenMutedNow`) ребёнок нигде не горит
«непросмотренным» концом хода (решение Стаса 05.12, продолжение 02.12 для
панели задач): ни на доске (ряд группы, `hideChildren: false`), ни в слотах
Home Assistant и openHASP, ни в `waiting` сводки `sensor.claude_sessions`.
Правило одно — `quietChildSession` в `bell-children-helpers.js`: `review` и
`idle` (с `attention` тоже) ребёнка уходят в `agentSeen: true`; вопрос и
`agentUnread` горят как раньше; режим `all`, неизвестный режим и непрочитанный
список детей — как раньше. Экземпляр `createChildIds` один на экспорт HA, доску
и панель задач (`service.js`).
Погашенных сессий там тоже нет (`streamdock.hideDimmed`, умолчание `true`): это
сессии из набора пикера, чьи кнопки сейчас спрятаны с панели задач
(`dimmedSessions()` в `src/mqtt/taskbar-hide.js`). Набор приходит, только когда в
пикере включена галка `hide dimmed windows`.
Внутри кольца контекста бывает метка: `?` — на вопросы можно ответить кнопками
доски (`canAnswer` в `progress-helpers.js`, общее с ними условие), `>` — идёт
фоновая команда; `?` важнее. Знак белый, жирный, круг внутри кольца
оранжевый у `?` и голубой у `>`. Кольцо серое, белое, жёлтое или красное по `streamdock.contextLevels` (умолчание 15/30/40).
Цвета кольца и пороги — копия ccfzf-picker, менять вместе с ним; под кольцом
тёмный круг, прямо на фоне кнопки эти цвета не видны.
В правом нижнем углу кнопки — буква модели (`O` Opus, `S` Sonnet…), полупрозрачная,
только у ребёнка head без своих детей (`modelLetter` в `dock/render.js`, решение
Стаса 05.12): `headId` строки, `leaf` дампа ccfzf и `modelFamily` из `state.json`;
нет любого — буквы нет. Имя, дотянувшееся до угла, получает кегль на ступень
меньше (`layoutBeside`). На дашборде та же буква — тоже в правом нижнем углу блока.
Карточка в `idle` становится цвета морской волны (`#0b7a75`), пока работает хоть
один потомок сессии, на любую глубину: head, который ждёт детей, не выглядит
простаивающим. Всё своё важнее: непросмотренный итог, вопрос и работа красят
карточку как обычно, а просмотренный вопрос и карточка с `?` остаются серыми.
Серой остаётся и сессия с открытым вопросом (`agentQuestionOpen`): состояние при
нём бывает `active`, и через 30 минут `settleStale` делает из него `idle`, а
вопрос остаётся.
Дерево — поле `headId` из дампа ccfzf (`indexHeads`), активность менеджер
считает сам (`agentChildrenActive` в `view-helpers.js`), до отбора слотов, так
что скрытые с доски дети тоже считаются. Потомок работает, если его окно
открыто, состояние (с учётом фонового агента) `active`, а `question` пустое. С
`active_descendant` в хуке ccfzf (`hooks/wt-progress.sh`) общее только `active` с
пустым `question`, это менять вместе. Остальное разное: хук смотрит на живой
процесс, а менеджер на открытое окно; фонового агента хук не учитывает; по 30
минутам молчания не отсекает; дерево берёт из каталога `children`, а не из
дампа. Ограничения: ребёнок без окна на этой машине не считается; ребёнок,
убитый без `stop`, но с открытым окном, считается работающим до 30 минут
(`settleStale`); если промежуточной сессии нет в дампе, цепочка на ней
обрывается; `head adopt` и `--release` видны со следующим обновлением дампа, при
скрытом пикере иногда позже 8 минут; объявленное ожидание (`claude-wt wait set
--kind decision` или `review`) карточку серой не держит: менеджер его не читает.
Серой её держат метка `?`, просмотренный вопрос и открытый вопрос (решение Стаса
01.12, «7a»). Без `headId` (старый ccfzf) карточки выглядят как раньше.
Признаки меток и потомков добавляет `dock/slots.js` после `buildSlots`, у openHASP и Home Assistant их нет. Всё из дампов для
`claudeWtSessions` берётся одним проходом (`loadSessionSourcesFor`).
Плагину claude-wt всё отдаёт один `GET /claude-wt/slots` (`version`, `count`,
`slots`; `ETag`, на ту же версию в `If-None-Match` — 304). Версия — хэш id
сессий и SVG. Нажатие с `?v=<version>` резолвится по снимку этой версии
(хранятся три последних **отданных** этим путём), неизвестная — 409 без
подъёма окна; без `v` — по последнему снимку. Предпроверки по mtime перед
сборкой нет намеренно: nb видит mtime с шагом 2 с, а слоты зависят ещё от окон
и отметок просмотра. Сборка дольше 500 мс пишется в лог (норма на nb — до 240).
**Долгий опрос слотов** (нота «Хвосты claude-wt - head», 09.12): `GET
/claude-wt/slots?wait=<мс>` с `If-None-Match`, совпавшим с кадром, ждёт смены
кадра среднего ряда не дольше `wait` (предел 10 с), потом 304; правила `wait` —
как у кнопок ответов ниже, обработчик общий (`replyLongPoll`). Признак
`X-Slots-Wait: 10000` — на каждом ответе этого пути, 200 и 304: плагин без него
опрашивает раз в 2 с, старый плагин `wait` не шлёт и получает прежнее. Сторож —
тот же `createAnswersWait`, но без окна и раз в 2 с (`SLOTS_REBUILD_MS`): кадр
слотов читает сеть и зовёт `getWindows()` (`claudeWtSessions`), поэтому не
чаще прежнего опроса плагина, а `refresh()` сам читает не чаще
`streamdock.interval`. Смены по данным сессий (новый вопрос, конец хода)
приходят с той же частотой, что и раньше. Сразу будит только смена ряда при
меню «ещё» (`onChange` у `createDock` из `setMenuSession`, через
`setImmediate` — после ответа на переход). `stop()` службы отдаёт ждущим 304
до `httpServer.close()`.
Плагин доски живёт отдельно: `/home/popstas/projects/js/streamdock-http-button`.

**Кнопки ответов на той же доске** (`src/claude-wt/dock/answers.js`) показывают
вопросы последнего ответа сессии активного окна WezTerm и печатают `1a ` в
терминал, а после последнего вопроса нажимают Enter. Он появляется на клавише
последнего ответа, остальные четыре пустые. Enter не ушёл или человек сходил в
другое окно — место прежнее. Двойному нажатию на любой из клавиш нажать Enter
мешает пауза 500 мс (ниже). Заводятся вместе с доской (`streamdock`). Фоновый
опрос есть только у долгого опроса (ниже) и только пока плагин ждёт; иначе окно
читается по запросу плагина и во время печати.
- **Команды** (решение Стаса 03.12, спека
  `docs/superpowers/specs/2026-12-03-dock-commands-design.md`). Вопросов нет
  (`choices` пусто), а сессия в `review`/`idle` — клавиши показывают
  `projects[].commands` её проекта (по `projectCwd || cwd`, как иконки окон), за
  ними `claudeWt.dockCommands`, дубль по `text` убран, шестая и дальше не видны.
  Список приходит из `claudeWtWindowChoices` полем `commands`, из конфига в
  памяти — нового чтения с диска нет. Нажатие идёт путём ответа и вставляет
  `<text>\n` (`send-text` вставкой, bracketed paste): перевод строки внутри
  вставки Claude Code не отправляет, и `/команда` в первой строке остаётся
  командой (замер на nb 03.12, все варианты — в спеке). Вставка идёт в позицию
  курсора и в непустое поле: команды набираются подряд в один промпт
  (`/worklog`, `/close-task`, свой текст — решение Стаса 03.12). Перед печатью:
  то же окно, сессия, `review`/`idle`, `choices` нет, та же команда на той же
  клавише, одна панель с заголовком сессии, поле ввода на экране (диалог
  разрешения поля не показывает); меток нет. Разные клавиши подряд встают в
  очередь и печатаются по порядку, паузы после показа у команд нет. Дребезг —
  повтор той же клавиши в той же сессии раньше 100 мс после принятого нажатия
  (`COMMAND_REPEAT_MS`) — 409. Неясная отправка: дошла, если поле
  заканчивается текстом команды (без пробелов).
  Повтор скилла (решение Стаса 06.12): короткое нажатие того же скилла в той
  же сессии, пока поле ввода на экране кончается вставленной им командой
  (`lastPaste`, `endsWithText`), жмёт Enter (`\r`, не вставка) — поле уходит
  целиком; срока нет, признак — поле. Решается в `type()` по прочитанному
  экрану, проверки те же (окно, сессия, панель, поле). Поле изменилось (дописано,
  легла другая команда, очищено) — обычная вставка. Действует в ряду «сделано»,
  на экране скиллов при вопросах и во время хода (там Enter ставит промпт в
  очередь хода). Запись сбрасывается после Enter, неудачной или неясной
  отправки, отказа и отката очереди.
  Текст и надпись с управляющими символами отбрасываются при разборе конфига:
  `\r` или конец вставки внутри отправили бы ввод.
- **Состояния верхнего ряда** (решение Стаса 03.12, спека
  `docs/superpowers/specs/2026-12-03-dock-context-design.md`). По приоритету:
  вопросы с буквами → диалог Claude Code → ошибка API (`continue`) → свободный
  вопрос (`да`, `делай сам`, дальше команды) → команды фазы → пусто, пока агент
  работает. Поля хука `freeQuestion`, `apiError`, `fresh` (state.json, ccfzf
  `.dock-hook-state`), без поля — false; `claudeWtWindowChoices` отдаёт их
  вместе с `question` (признак AskUserQuestion), `contextPct` и `task` (дамп).
  - Ряд команд собирает `dockCommandsFor` для фазы (`fresh` без `choices` и
    не `active` → `start`, иначе `done`): `projects[].commands` → выученные скиллы проекта из
    `<progressDir>/dock-skills.json` (пишет ccfzf, читает `dock-skills.js` по
    сроку 30 с через `r+`, только когда доска просит кадр) → `dockCommands`.
    Сначала фаза (`when`), потом дубли по `text`, потом `minContext` и
    `hideWithTask`. Выученные получают только места, оставшиеся после видимых
    закреплённых и общих (`slots`: пять, при свободном вопросе три), поэтому
    `compact`, `brs`, `head` с доски не вытесняются. Без полей в конфиге
    действуют правила по тексту: `/compact`
    — от 15% контекста (ноль — «данных нет» — прячет), `/sess2task` —
    прячется при задаче (`task` дампа ccfzf; ключа нет — виден).
  - Ответ с Enter (`reply`) — печать текста вставкой в **пустое** поле, ожидание
    его в поле (до `WAIT_MS`), повторная проверка сессии и окна, Enter без
    вставки. Не дошло до Enter — `unclear`, текст остаётся в поле. Пока ответ в
    очереди или ушёл меньше 3 с назад (`REPLY_HOLD_MS`), второй — 409, клавиши
    ряда пустые (state.json ещё не успел сказать `active`). Нижняя «да, Enter»
    профиля (Ctrl+Enter → AHK `SendText("да")` + Enter) остаётся как есть.
  - Пункт диалога (`dialog`) — цифра без вставки и без Enter (Claude Code
    выбирает по цифре сразу, замер 03.12). Сессия ждёт человека: `state:
    question` (разрешение, план) или `active` + `question` (AskUserQuestion).
    Пункты разбирает `dialogOptions` (`wezterm-screen.js`): поля ввода нет,
    курсор `❯ N.`, номера подряд с 1, ниже не больше двух строк подвала (в
    WezTerm под ним ещё линия и место статуслайна до трёх строк); курсор
    на пункте со своим полем ввода (`Type something`, `Tell Claude what to
    change`) — клавиши пустые, цифра напечаталась бы туда (`typing`). Экран
    читается в фоне, в кеш, не чаще раза в секунду и только пока сессия
    активного окна ждёт человека; кеш сбрасывается при смене окна или сессии,
    уходе из ожидания и после нажатия. Перед цифрой экран читается снова и
    сверяется тело (`body`, у разрешения — команда), вопрос, список и пункт под
    цифрой. Журнал: `streamdock: диалог,
    сессия …, клавиша N, пункт N "<текст>" диалога "<вопрос>": отправлено`.
- **Меню «ещё…»** (этап 2, `dock/menu.js`, `dock/menu-open.js`, контракт —
  README плагина, «The "more" key»). `POST /claude-wt/answers/more` без тела —
  открыть меню для сессии активного окна или закрыть открытое;
  `?slot=N&v=<версия слотов>` — долгое нажатие на слоте: меню сессии слота
  по снимку `dock.frame()` (`resolveAt`), окна не переключаются, открытое меню
  заменяется; старая версия — 409, слот вне доски — 400, пустой слот — меню
  из пустых клавиш. Ответ 200 — кадр, у открытого меню с `mode: 'menu'`; у
  главного экрана `mode` нет. Пункты `terminal zed explorer codex pr`
  (`menuItems`): шелл на pc-virt (`openShellInDir`, шаблон `shellLaunch`),
  Zed (`dockMenu.zedSshHost` или путь по `dockMenu.pathMap`), Проводник по
  карте, новый codex (`openCodexInDir`, у codex-сессии пусто), `pr_url` через
  `rundll32 url.dll,FileProtocolHandler`. Свои процессы — без шелла. Пункт без
  цели — пустая клавиша без `<text` (плагин такие не нажимает). Сессия и пункты
  берутся один раз, при открытии; пока меню открыто, кадр окна не читает.
  Главный экран возвращают пункт, вторая «ещё» и `dockMenu.timeoutMs` (10 с)
  без нажатий — единственный новый таймер, `unref`. Каждое открытие и закрытие
  — новая версия и пауза `PAUSE_MS.menu` (500 мс): нажатие по кадру до
  перехода — 409, ответ не попадает в пункт, пункт — в ответ. Результат пункта
  — `GET …/result?v=` как у печати: `sent` или `refused` с причиной открывашки;
  текст исключения — только в журнал (`streamdock: меню «ещё», <пункт> для
  сессии …`).
- **Ряд группы head при меню «ещё»** (решения Стаса 04.12 и 05.12, `dock/nav-row.js`).
  Пока меню открыто на сессии S (любым путём; экран скиллов не в счёт), средний
  ряд доски (`GET /claude-wt/slots`) — группа S: S — корень (без `headId`) —
  его потомки на любой глубине; S — ребёнок — корневой head первым («к head»),
  дальше все потомки корня, S на своём месте. Среди потомков coord (`co-*`)
  первыми, остальные по `streamdock.sort`; только с открытым окном, не больше
  `slots`, `hideChildren`/`hideDimmed` не применяются. S в ряду всегда: не
  влезла — вытесняет последнюю клавишу; в ряду одна S — ряда нет (решения head
  05.12). Группы нет — ряд и версия не меняются. Родство — полное дерево `heads` дампа из того же чтения
  (`claudeWtSessions().heads`): в списке сессий только сессии со слотом.
  Переход меню (`menuChanged` в answers.js) синхронно зовёт
  `dock.setMenuSession(id, nonce)`: ряд пересобирается из последнего чтения,
  без сети, до ответа на `answers/more` и до кадра ответов с новым `mode`.
  Режим (`nav:<S>:<nonce>`) входит в хэш версии; `resolveAt` по кадру другого
  режима — `stale` (409), иначе после открытия меню нажатие по старому ряду
  подняло бы верхнеуровневую сессию. Нажатие клавиши ряда группы
  (`claude-dock-press`, `{nav: true}`) закрывает меню (`answers.leaveMenu`,
  будит долгий опрос) и поднимает окно; long-press на ней — меню этой сессии.
- **Экран скиллов при ответах и во время хода** (решение Стаса 04.12). У
  сессии активного окна открыты вопросы (`canAnswer`) или идёт ход (`active`,
  не диалог — `busy`) — `POST …/answers/more` без тела вместо меню открывает
  её ряд «сделано» (`commands`; при `choices` и в `active` фаза всегда
  `done`, и на первом ходе чистой сессии): до отправки ответов можно дописать
  команды, во время хода — набрать черновик или поставить скилл в очередь.
  Цикл — ответы (ряд хода) → скиллы → ответы (ряд хода), меню при открытых
  вопросах и во время хода недоступно; долгое нажатие слота — меню, как
  было. Кадр — снимок при открытии, наружу `mode: 'menu'`
  (плагин подсвечивает «ещё»). Короткое нажатие скилла — вставка
  `<текст>\n` без Enter, удержание — `submit` с проверкой пустого поля;
  принятое нажатие, вторая «ещё» и `dockMenu.timeoutMs` возвращают ответы
  или ряд хода, с тем же переходом и паузой, что у меню. Во время хода
  Claude Code ставит отправленный с Enter промпт в очередь хода; проверки те
  же, что у скилла «сделано» (`submit` — только в пустое поле), кроме
  `canCommand`: скилл хода (`busy`) сверяется только со своим местом в
  `commands` и тем, что ход ещё идёт. Ход кончился, пока экран открыт, —
  отказ `агент закончил ход` (в конце хода могли прийти вопросы, и вставка
  легла бы посреди серии ответов); агент открыл диалог — отказ. Скилл при
  ответах (`amid`) перед печатью сверяется с `choices.id` и своим местом в
  `commands` (новый ответ агента — отказ, в чужой ответ ничего не вставится),
  шаг ответов и место Enter не сдвигает и дописывается в серию: Enter после
  `1a → скилл` ждёт в поле оба. После скилла с Enter клавиши ответов того же
  `choices.id` пустые `REPLY_HOLD_MS`. Журнал: `streamdock: экран скиллов
  открыт[ во время хода]|закрыт …`.
- **Этап 3** (спека — нота «Контекстные кнопки доски StreamDock», «Спека этапа 3»).
  - «Ждёт меня» (`dock/waiting.js`): ряд был бы пуст — агент активного окна
    `active` или окно не сессия Claude — и есть ждущая: клавиша 1 `→ <имя>`.
    Ждущая — открытое окно этой машины, непросмотренное (`agentSeen`/
    `agentUnread`, решение coord 1a): вопрос (разрешение, AskUserQuestion) или
    review/idle-attention без тихого хода (`quietHidesButton`); готовые дети
    head (`childIds`) не зовут, их вопросы зовут (2a); так же погашенные
    (`dimmedIds`, 3a). Самая давняя по
    `lastActivity`. Список считает `createDock.refresh()` по всем сессиям
    снимка, кадр ответов берёт его `dock.waiting()` — без сборки и чтений.
    Нажатие — `claude-focus` с `raiseOnly`, мимо очереди; 1,5 с после
    принятого нажатия клавиши нет (палец ещё на `1a`/`да`).
  - Блок кода (`codeBlocks`/`codeBlocksCommand` хука ccfzf #79,
    `normalizeCodeBlocks`): `копир.` у любого финального ответа с блоком
    (требование head), в том числе у чистой сессии и у хода head от ребёнка.
    У review/idle без `choices` и без ошибки API последний необрезанный блок
    даёт `копир.` на месте последнего выученного скилла (`learned` из
    `dockCommandsFor`), без выученных — на клавише 5; в ряду вопросов с
    буквами — на клавише 5, если она свободна (`withCopy`, только копирование). Нажатие — блок в буфер (`dock/win-input.js`: PowerShell,
    скрипт `-EncodedCommand`, текст base64 в stdin, CRLF), файл перечитывается
    и сверяется по хэшу. `codeBlocksCommand` — `/sdd-compact`: вместо неё
    `compact →` — `/compact\n` вставкой в пустое поле (вид клавиш команд),
    Enter, сразу текст блока вставкой, 200 мс, Enter; вторая половина без
    проверок поля и состояния (сессия сжимается), только то же переднее окно
    и что `/compact` не остался в поле (иначе блок ушёл бы его аргументом); не
    ушла — блок в буфер, `unclear`. Тот же блок второй раз не уходит (`compactSent`: сессия → хэш,
    ставится при приёме, снимается на `refused`). Блок с управляющими
    символами (кроме `\n`, `\t`) промптом не уходит — только `копир.`. Текст
    блока не попадает ни в кадр, ни в журнал (там длина).
  - Удержание: `POST …/<N>/press?v=…&hold=1`. У `option` (вопросы с буквами)
    ответ печатается как обычно, затем ожидание его в поле (`WAIT_MS`),
    проверка окна и сессии и комбинация `claudeWt.dockDictation` (умолчание
    `ctrl+space`, пусто — выключено) через PowerShell `keybd_event` (срок 4 с); переднее
    окно сверяется с hwnd в том же процессе прямо перед нажатием. Неудача
    диктовки — только журнал (`streamdock: …: диктовка не включена — …`),
    результат `sent`. У команд (`command`: выученные скиллы и закреплённые)
    удержание — отправка (решение Стаса 04.12): как ответ с Enter, вставка
    только в пустое поле, когда команда легла — Enter (`sendEnter`); один за
    раз и не после нажатий в очереди (`REPLY_HOLD_MS`, `lastReplyPress`).
    Флаг `submit` — на копии действия в `target`, кадр не меняется, короткое
    нажатие той же клавиши по-прежнему только вставляет. В журнале —
    `команда с Enter`. У остальных клавиш `hold` не значит ничего.
  - Надписи команд (скиллов) и имя у `→` переносятся по правилам имени слота
    (`layoutTitle` из `render.js`, с параметрами полосы и верхнего кегля):
    команда — во всю клавишу по центру, `→` — строкой сверху, имя без `-head`
    в полосе имени слота.
- **Долгий опрос** (решение Стаса 04.12, нота «Быстрое переключение верхнего
  ряда доски», `dock/answers-wait.js`). `GET /claude-wt/answers?wait=<мс>` с
  `If-None-Match`, совпавшим с кадром, ждёт смены кадра не дольше `wait`
  (предел 10 с, `MAX_WAIT_MS`), потом 304; версия другая, `If-None-Match` нет
  или `wait` не число больше нуля — ответ сразу, как без `wait`. Плагин шлёт
  ровно `wait=8000` (меньше своей отметки «устарело», 9 с). Каждый ответ этого
  пути, 200 и 304, несёт `X-Answers-Wait: 10000` — признак поддержки: плагин без
  него (старый менеджер) опрашивает раз в 2 с, старый плагин `wait` не шлёт и
  получает прежнее. Сторож, пока есть ждущие: раз в 100 мс `getActiveWindowId()`
  (`GetForegroundWindow`), полная сборка `frame()` — на смене hwnd и раз в 1 с
  (новый вопрос, конец хода, вкладка WezTerm в том же окне). Сразу будят
  ждущих: принятое нажатие и «ещё» (http-обработчик после ответа), откат,
  закрытие меню по сроку и дочитанный экран диалога (`onChange` у
  `createAnswers`). Ждущих нет — таймеров нет. Клиент закрыл соединение —
  ждущий снят (`res.on('close')`); `stop()` службы отдаёт всем 304 до
  `httpServer.close()`. `getWindows()` сторож не зовёт.
- **Маршруты.** `GET /claude-wt/answers` → `{version, keys: [{key: 1–5, svg}]}`
  с `ETag` и 304, как у слотов; `?wait=` — долгий опрос (выше). `POST /claude-wt/answers/<1–5>/press?v=<version>`
  без тела → сразу 200 `{version, keys, queued: true}` с кнопками следующего
  шага (текст ещё не напечатан: печать идёт по очереди после ответа) или 409 с
  кадром, без `reason`: старая версия, пустая клавиша, пауза, нажатие для другого
  окна, сессии или ответа, пока очередь не пуста, или устаревший шаг. Нажатие
  при 409 отбрасывается, а не откладывается. Что вышло с напечатанным, отдаёт
  `GET /claude-wt/answers/result?v=<версия, с которой нажали>` (`no-store`): он
  отвечает, когда печать закончилась и состояние с паузой уже обновлены, — `200
  {result: 'sent'}`, `{result: 'refused', reason}` (проверка не прошла, ничего
  не отправлено), `{result: 'unclear', reason}` (неясно, ушёл ли текст) или
  `{result: 'dropped'}` (не печаталось: не прошло одно из прежних нажатий), а
  неизвестная версия, например после перезапуска, — `404`. Помнятся 20 последних
  законченных результатов, повторный запрос отдаёт тот же. Ушёл клиент, не
  дождавшись, — ничего не отменяется, ошибки в логе нет. `reason` — только готовые
  фразы из `answers.js` и `press-queue.js`, id сессии в ответах не бывает; чужие
  тексты (заголовок панели, stderr, исключение) пишутся в лог. Исключение в
  `frame()`, `press()` или `result()` — 500 без текста.
- **Доступ.** Порт открыт в сеть без авторизации, поэтому всё под
  `/claude-wt/answers` отвечает 403, если адрес не loopback или `Host` не
  `127.0.0.1`/`localhost` (защита от подмены DNS). Проверка — первая в
  обработчике. Остальные пути она не трогает: их зовут с других машин.
- **Версия на одно нажатие.** Она случайная и меняется с окном, сессией,
  `choices.id`, шагом и `state`, а ещё сразу при приёме нажатия, синхронно, до
  первого `await`. Старые кадры не хранятся, в очереди версия нажатия служит
  ключом его результата.
- **Два шага.** Подтверждённый (в памяти сессии) растёт, только когда текст
  ушёл. Показанный — шаг после последнего нажатия в очереди, по нему строятся
  кадр и версия; очередь пуста — он равен подтверждённому. В очереди только
  нажатия одного окна, сессии и `choices.id`. Нажатие по устаревшему шагу, когда
  ту же сессию показали в другом окне, пока ответ печатался, — 409: иначе ответ
  напечатался бы там второй раз. Не дошло одно нажатие (отказ или неясная
  отправка) — очередь очищается целиком, остальные получают `dropped`, показанный
  шаг возвращается к подтверждённому, версия меняется. Повторной отправки нет.
- **Паузы.** Ответ на нажатие или откат показал новый шаг — и нажатие в
  следующие 100 мс отбрасывается, если показан вопрос, 500 мс, если Enter или
  пустые клавиши, 1000 мс после отката и если кнопки не прочитаны или не
  построены. Отсчёт идёт от готового кадра: он читает `V:` и может задержаться;
  печать и показ пауза не задерживает. 409, в котором версия кадра новая, тоже начинает
  паузу: иначе отказ мог бы показать Enter, а второе быстрое нажатие его
  отправило бы. Версия прежняя — пауза не продлевается. Идущую паузу новая не
  укорачивает, обычный опрос паузу не начинает. **Долгая синхронная работа паузу
  продлевает:** нажатие, пришедшее, пока служба занята, обрабатывается после этой
  работы, и пауза к тому времени могла бы закончиться. Поэтому `checkSession` и
  запуск каждого вызова wezterm (не ожидание его конца) идут через `keepPause`:
  начались во время паузы и заняли от 100 мс — её конец сдвигается на всё это
  время, даже если они бросили исключение. Более короткие в паузу входят: обычная
  проверка (23–46 мс) не должна удлинять паузу 100 мс. `await` в `keepPause` быть
  не должно: через неё идёт и `send`.
- **Печать.** Нажатия печатаются строго по одному, после отправки ответа на
  запрос, и каждое проходит все проверки ниже. Срок от приёма до отправки — 3 с,
  проверяется вместе с активным окном прямо перед `send`. **Enter после серии**
  (ответов, напечатанных подряд, пока очередь не опустела): если он из той же
  серии или с последней отправки ответа прошло меньше 500 мс, поле ввода должно
  заканчиваться всеми ответами серии (сравнение без пробелов), а их нет —
  экран перечитывается раз в 50 мс до 500 мс, потом отказ; после ожидания
  `checkSession` повторяется. Иначе Enter, как и раньше, уходит при любом
  непустом поле: человек мог дописать текст.
- **Проверка перед печатью.** Активное окно, сессия, `choices.id`, `review` или
  `idle` — по state.json через `r+` мимо кешей; одна панель с заголовком
  сессии, поле ввода (перед Enter не пустое) и хотя бы одна метка из
  `choices.marks` на экране. Метка нужна, потому что у двух сессий может быть
  одно имя, и заголовок их не различит. Активное окно сверяется ещё раз прямо
  перед `send`, **между ними не должно быть ни одного `await`** — в
  `wezterm-cli.js` до `execFile` тоже. Если неясно, ушёл ли текст, отправка не
  повторяется: один раз читается поле.
- **Чтение.** `claudeWtWindowChoices` читает state.json через
  `createProgressReader`: в службе — из общего хранилища, без фона — со своим
  кешем на один файл. В отличие от `loadProgress`, залипшая `active` здесь
  остаётся `active`. `fresh` перед печатью всегда синхронный, через `r+`, мимо
  хранилища. Его результат кладётся в хранилище, и более старое фоновое чтение
  его не заменит. Не прочиталось — отказ. Индекс сессий и при нажатии берётся
  из памяти.
- **Лог нажатия.** `(queue N мс, check N мс, list N мс, get-text N мс, send N
  мс, loop N мс)`. Если Enter ждал ответы серии, перед `send` стоят ещё `wait` и
  второй `check`, а после неясной отправки за `send` идёт ещё один `get-text`.
  `loop` всегда последний. Чего печать не начинала, того в строке нет. `queue` —
  от приёма нажатия до начала проверок, `check` — проверка сессии, `loop` —
  самая долгая задержка цикла событий за время печати (`src/loop-watch.js`).
  Синхронный `check` сам попадает в `loop`, а ожидания до приёма запроса здесь
  нет, оно видно только в логе плагина.
- **`choices` пишет хук ccfzf**, верить можно только тому, что прошло
  `normalizeChoices`: из него собирается текст для терминала. Функции экрана в
  `wezterm-screen.js` — копия `ccfzf/cli/lib/type.mjs`; если изменится экран
  Claude Code, править обе. Сокет WezTerm ищется по списку каталога, а не
  `existsSync`: на Windows `stat` на таком сокете может отказать.

**Ответы из пикера по sessionId — `/claude-wt/session-answers`** (решение
Стаса 06.12, ADR `docs/adr/0001-picker-answers-via-manager.md`, контракт — план
`docs/superpowers/plans/2026-12-06-session-answers.md`). ccfzf-picker в режиме
ответов показывает вопросы любой сессии этой машины и отвечает, не поднимая её
окно. Модуль `src/claude-wt/dock/session-answers.js`, проверки — общие с доской
(`dock/answer-checks.js`, `wezterm-screen.js`); от блока `streamdock` не зависит,
заводится в службе всегда.
- **Маршруты.** `GET /claude-wt/session-answers[?id=<sessionId>]` → кадр
  (`kind: choices|dialog|review|none`, `reason` у `none`, `waiting` — ждущие, на
  которых можно ответить, самая давняя первой; без `id` — кадр первой из них).
  У `choices` — `message`: полный текст хода без блока вопросов из
  `<id>.asked.json` того же `choices.id` (хук ccfzf, до ~16 КБ, 09.12), пикер
  рисует его под вопросами; не строка или пусто — поля нет. Он входит в
  содержимое кадра: сменился текст — новая версия. Доска asked.json не читает.
  Кадр `dialog` (B2, 09.12, план `docs/superpowers/plans/2026-12-09-dialog-frame.md`)
  берёт вопрос, подписи пунктов и `message` из `<progressDir>/<id>.dialog.json`
  хука ccfzf (`readDialog` в `asked.js`, без кеша, как asked.json): файл пишется
  на tool-start AskUserQuestion из `tool_input`, стирается на tool-done, новом
  промпте и stop; `message` хук дописывает позже, перезаписью, — кадр получает
  новую версию. Файл того же вызова — `question` равен `question` state.json;
  чужой, кривой или без списка `questions` — как без файла: вопрос из
  state.json, пункты с экрана. Вкладку целого диалога выбирают конец её
  вопроса над пунктами и подписи (на экране — начало подписи, без пробелов, по
  порядку; у прокрученного — равенство): ровно одна — кадр из неё, иначе пункты с экрана;
  вкладка с `multiSelect` — `none`. `description` пунктов в кадр не идёт.
  Прокрученный диалог (ADR 0003, низкое окно): Claude Code сам прокручивает
  список пунктов, часть скрыта за `↓`/`↑` в колонке номеров, `dialogOptions`
  его не разбирает — разбирает `scrolledDialog` (`wezterm-screen.js`, только для
  пикера, доска его не зовёт). Отвечается только по файлу: строка `Ask ·
  <header>` с header вкладки, под ней ровно её вопрос (переносы не считаются),
  подвал `Enter to select · Esc to cancel`, видимые пункты подряд с подписями
  вкладки, пункт своего текста `k+1` пропускается и в кадр не идёт; печатается номер 1..k вкладки, после цифры видимый кусок должен
  смениться, иначе `unclear`. Без файла — `none`, как раньше. В state.json
  `toolUseId` нет: «открыт этот вызов» — `question` state.json, `toolUseId` — из файла хука (остаточный риск
  одинакового вопроса принят, ADR 0003). Claude Code
  2.1.340 пишет пункт со своим полем как «Type something else» — он в кадр не
  идёт и, под курсором, даёт `typing` (`FREE_TEXT`, `AUX_OPTION`).
  Кадр `review` (ADR `docs/adr/0004-review-frame.md`, план
  `docs/superpowers/plans/2026-12-09-review-frame.md`, 09.12): готовая сессия
  без вопросов (`review` или `idle` после `attention`, правило доски
  `readyWaits` в `waiting.js`) — `{…, kind: 'review', text, textFrom:
  'answer'|'summary', notesOk: true}` без `questions`. `text` — полный ответ
  из `<progressDir>/<id>.answer.json` хука ccfzf (`readAnswer` в `asked.js`,
  без кеша; `{text, at}`, `at` — unix-с, шкала `turnAt`; пишет на stop хода с
  непустым ответом, до 16 KiB, стирает на start и пустом stop): файл свежий,
  только если `at >= turnAt`, иначе — `summary` state.json. Файл читается
  только у цели кадра, экран кадр `review` не читает (бюджет опроса), только
  нажатие. Identity `review:<turnAt>` (`turnAt`/`summary` отдаёт
  `claudeWtWindowChoices`): `review` → `idle` по `attention` — та же версия
  (`state` у `review` в содержимое не входит), а не `lastActivity`, иначе
  набранный ответ получал бы 409. Тёзка с тем же заголовком — `none`, как у
  диалога; перед печатью ещё и обход окон: второе окно терминала с тем же
  заголовком (индекс сводит их к одной сессии), окна не перечислены или
  своего нет в списке — `refused`. Просмотренная
  готовая по id открывается (как просмотренный вопрос), в `waiting` её нет.
  `turnAt` хук не двигает на ходе без промпта человека (`<task-notification>`),
  поэтому перед вставкой и перед Enter нажатие перечитывает текст кадра
  (answer.json, без него — `summary` state.json): сменился до вставки — 409,
  после — `unclear`, Enter не нажат. Окно нажатия — то же hwnd, что у кадра,
  иначе `refused` «окно сессии сменилось».
  В `waiting` — правила доски (`waitingSessions`), окно WezTerm, вопрос с
  вариантами, диалог с текстом или готовая; у диалога экран читается тут же (только у
  них и только по запросу), multiSelect и прочие `none` не в списке.
  `includeSeen=1` в query и `includeSeen: true` в теле нажатия (настройка пикера,
  07.12) добавляют и уже просмотренные **с вопросами** (`agentAsks`,
  разрешение, AskUserQuestion), список один, по давности: снят только фильтр
  «просмотрено» (`agentSeen` и тихий ход с просмотренным громким итогом), доска
  флаг не передаёт. Готовые без вопросов и с флагом — только непросмотренные,
  не тихие, не дети head, не погашенные (иначе список проверки не пустеет). `POST
  /claude-wt/session-answers/press` с телом `{id, version, picks, notes?}` → `200
  {result: sent|refused|unclear, reason?, frame}`, `409 {error: 'stale', frame}`,
  `400 {error}`. Доступ — как у `/claude-wt/answers`: 403 не с loopback или с
  чужим `Host`, проверка по префиксу и первой.
- **409 или refused.** Сменилось то, на что отвечают (`choices.id`, вопрос
  диалога в state.json, агент работает или вопросов нет), — 409 с новым кадром.
  Вопрос тот же, а не прошла проверка окна или экрана (тёзка в окне, метки не
  видно, поле не пустое, не та панель, не тот диалог, идёт другая отправка) —
  `refused`. Пары не из кадра — 400, версия не сгорает.
- **Окно** — по `windowId` строки сессии, а не активное; `claudeWtWindowChoices`
  должен вернуть ту же сессию, иначе окно у тёзки. Проверки «активно другое
  окно» нет. Версия кадра своя (не доски), на сессию, новая — только при смене
  содержимого (время и `waiting` не в счёт); принятое нажатие гасит её
  синхронно. Отвеченный `choices.id` или ход готовой (`review:<turnAt>`) дальше —
  `none` «ответ отправлен», пока хук не сменит ответ; отвеченная сессия на 3 с
  выпадает из `waiting`.
- **Печать.** Варианты — `1a 2b` вставкой в пустое поле, Enter, когда текст
  лёг (≤ 1,5 с), с перепроверкой `choices.id` перед Enter. Готовая — `notes`
  при `picks: []` (`picks` не пуст — 400) тем же путём; сверка: окно этой
  сессии, не тёзка, поле пустое, state.json всё ещё `idle`/`review` с тем же
  `turnAt` (иначе 409); отметка «просмотрено» после кадра нажатие не отменяет. Диалог — цифра без
  Enter, после неё ждём ухода диалога с экрана (≤ 1 с, не ушёл — `unclear`);
  «Type something.» и «Chat about this» в кадре нет (вопрос не отвечают),
  номера остальных — как на экране. Перед каждой отправкой state.json
  перечитывается ещё раз, синхронно с `send`. У диалога тёзка с тем же
  заголовком среди открытых — `none` (сверить окно нечем, у вариантов
  сверяет метка). У AskUserQuestion с
  несколькими вопросами следующая вкладка — снова `dialog`, вопрос с экрана
  (state.json держит только первый). AskUserQuestion с
  multiSelect (флажки `[ ]` и строка Submit, `dialogOptions().multi`) и диалог разрешения —
  `none`. Отправка одна за раз; неясная не повторяется. Лог — строки
  `session-answers: <имя> (<id>): ответ "1a 2b" — sent`. Фонового опроса нет.
- **`notes` — аннотации пикера** (решения Стаса 09.12, план
  `docs/superpowers/plans/2026-12-09-answers-notes.md`). Необязательная строка,
  собранная пикером; печатается одной вставкой `1a 2b`, `\n\n`, `notes`, при
  `picks: []` — одна `notes`. `picks: []` — только с непустой `notes`; пустая
  `notes` = нет поля. 400: не строка, длиннее 8000, управляющие символы кроме
  `\n` и `\t` (C0, DEL, C1: ESC закрыл бы bracketed paste), `notes` в кадре
  `dialog`, а при `picks: []` — `!` или `/` в начале (после пробелов): `!`
  включает shell-режим Claude Code, `/команда` выполняется; невидимый префикс
  Claude Code вырезает, поэтому причина по-английски для пикера, формат не
  меняется; у кадра `review` своя: `Reply starts with ! or /: … Rephrase it.`
  (выбрать вариант там нечем). `\r\n`/`\r` → `\n`; невидимые (U+200B, U+00AD, U+FEFF, bidi…)
  вычищаются: Claude Code вырезает их по первому Enter и ждёт второго. ZWJ и
  селекторы эмодзи не трогаются. Кадр `choices` несёт `notesOk: true`: старый
  менеджер `notes` молча игнорирует, без признака пикер аннотации не включает.
  В лог — только длина `notes`. Сверка поля: тот же текст без пробелов или одна
  плашка свёрнутой вставки — от 3 переводов строки `[Pasted text #N +M lines]`
  (M — число `\n`; WezTerm на nb переводы не удваивает, живая проверка 09.12), длинная без
  переводов (длиннее ~800 символов) — `[Pasted text #N]`; плашка на текст,
  который не сворачивается (меньше 3 переводов и не длиннее 700), или чужой
  текст рядом с плашкой — не прошла. После Enter поле должно опустеть или
  пропасть (≤ 500 мс); текст остался или экран не прочитан — `unclear`, но
  вопрос уже считается отвеченным: второй раз не печатается. Ожидание вставки —
  до 1,5 с (было 500 мс). Оба ожидания кончаются к сроку нажатия 3 с от его
  начала (пикер ждёт ответа 5 с, остальное — на кадр в ответе): вставка не
  легла или прочитана после срока — `unclear` без Enter, срок вышел, пока уходил Enter, — поле не
  проверяется, `unclear`. Предел тела нажатия — 64 КБ (было 4 КБ).
  Свёрнутую вставку Claude Code отдаёт агенту одним сообщением в обёртке
  `\n\n<pasted_content id=…>\n…\n</pasted_content …>\n`, таб — 4 пробела
  (живая проверка 09.12); несвёрнутая доходит как есть.

**Входящие (Telegram, почта) — третий житель службы без брокера.**
`src/mqtt/telegram-inbox.js` (чистая часть — `src/claude-wt/telegram-inbox-helpers.js`)
опрашивает `dir` элемента `claudeWt.inboxes` с `name: telegram` и на каждый новый
`*.md` в корне открывает окно сессии `tg-<имя>` (или по шаблону `sessionName`, у
отправителя из `sessionNameByUser` — по его шаблону; `{task}` там — первый
`/task/<id>` из текста файла, единственное место, где наблюдатель читает
содержимое) через `openInboxSession` (`src/claude-wt/inbox.js`): дорога
проектного хоткея без поиска открытого окна, но шаблон свой —
`claudeWt.launchInbox`, `launchNew` не трогается. Конфиг читается на каждом
проходе, так что включение не требует перезапуска. Имя файла пишется в
состояние (`telegram-inbox.json` рядом с `claudeWt.statePath`) **до** запуска
терминала: упавший запуск не повторяется, зато и пачкой на рестарте ничего не
откроется. Окна открываются в фоне (`background` элемента, по умолчанию
`true` → `raise: false` у `focusSpawnedWindow`): место как у всех, фокуса и
переключения стола нет — входящее приходит само, без просьбы человека. Очередь
всё равно ждёт окно предыдущего файла и `gapMs` (1000) после него: окна не
вываливаются пачкой, а с `background: false` не дерутся за фокус. По той же причине имя сессии
не повторяется: выданные имена лежат в `sessions` того же файла состояния, повтор
получает `-2`, `-3`, а забывается имя вместе с файлом (`pruneProcessed`). Окна в цикле не
перечисляются, бюджет ниже не задет. Имена с `;`, кавычками, `$`, `\` и
управляющими символами пропускаются: до удалённого шелла через wt → ssh они не
доживут.

**Inbox'ов несколько: список `claudeWt.inboxes`, telegram — его элемент.** Элемент
— карта с `name` (`telegram`, `email`, …); `name: telegram` даёт приставку сессии
`tg` и файл состояния `telegram-inbox.json` (`sessionPrefixFor`,
`inboxStatePathNextTo`), у остальных `<name>-inbox.json`. Сменить имя telegram
значит после деплоя заново открыть всё, что лежит в папке. Блок
`claudeWt.telegramInbox` не читается (решение Стаса 06.12): наблюдатель пишет
`warn` «claudeWt.telegramInbox больше не читается, перенеси в inboxes как
name: telegram» один раз, пока блок лежит в конфиге
(`legacyTelegramInboxWarning`). Список собирает `resolveInboxes`; умолчаний у
элементов нет (нужен `script` или `skill`). Повтор имени, а у включённых — папки или файла состояния — ошибка
`[inbox]` в журнале, первый побеждает. Очередь открытия общая на все inbox'ы,
и выданные имена сессий тоже общие: окна ищутся по заголовку. Журнал —
`[inbox:<name>]`. На вкладке Claude полей inbox'ов нет (`gapMs` и `background`
убраны с формы): список правится в YAML, Settings → Open config.

**У элемента `script` ИЛИ `skill`** (`normalizeInboxConfig`: оба или ни одного —
`problem`, inbox не стартует). Со `script` всё как раньше (`launchInbox`, три
позиционных слота). Со `skill` окно открывается шаблоном `launchInboxSpec`:
на pc-virt `claude-wt inbox open --spec <base64>` (ccfzf), параметры — один
base64-JSON spec v1 (`src/claude-wt/inbox-spec-helpers.js`, контракт — в
`docs/adr/0002-inbox-open.md`). Скилл файла выбирает менеджер
(`inboxSkillFor`: `skillByUser` по `{user}`, иначе `skill`), команда его не
выбирает. `canonicalName` — имя по шаблону без `-2`/`-3`, нужно `once`.
Живой конфиг nb переключается по одному inbox'у после выкатки обеих сторон.

**Повтор потерянного окна (один раз).** Файл всё ещё в корне через 10 минут
после открытия (`RETRY_AFTER_MS`), с выданным именем сессии в `sessions`, не
старше суток (`RETRY_MAX_AGE_MS`, месячный застрявший файл не открывается) —
`planInboxRetry`; перед повтором `isInboxSessionLive(имя)` (окно терминала с
таким заголовком): есть окно — не повторять. Отметка `retried: { файл: когда }`
пишется в `<name>-inbox.json` **до** повтора и только когда не пуста: файл без
повторов байт в байт как у прошлой версии. Повтор берёт то же имя сессии и не
трогает `processed`. Относится и к `script`-inbox'ам.

**Пауза входящих — в памяти службы, на все inbox'ы сразу.** `startInboxes`
(`src/mqtt/telegram-inbox.js`) держит флаг паузы (чистая часть —
`src/claude-wt/inbox-pause-helpers.js`); на диск он не пишется, так что
перезапуск службы или трея паузу снимает — так задумано, забытая пауза иначе
молча глотала бы входящие. Файлы, пришедшие за паузу, **не** помечаются
обработанными: после снятия они открываются по одному через общую очередь
(`gapMs`). Срок проверяется на следующем тике опроса, а не таймером, поэтому
сон ноутбука его не пересиживает. Повторная пауза заменяет срок отсчётом от
«сейчас», бессрочная побеждает. Срок — целые миллисекунды и не больше 10080 минут (`MAX_PAUSE_MINUTES`): трей читает `until` как i64, дробь или огромное число он бы отбросил. Команды службы `inbox-pause` (тело
`{"minutes":30}` или `{}`), `inbox-resume`, `inbox-status` — только http
(`POST /inbox/pause|resume|status`, `HTTP_ONLY_COMMANDS` в `service.js`: ретейн по
MQTT повторял бы паузу на каждом старте) и только с локального адреса (иначе
403, кривые `minutes` — 400; `LOCAL_ONLY_COMMANDS` в `http-server.js`). CLI:
`node src/index.js inbox pause [minutes]`, `inbox resume`, `inbox status`. В журнале
`[inbox] paused for N min (until HH:MM)`, `[inbox] paused until resumed`,
`[inbox] pause expired`, `[inbox] resumed, N files queued`. Трею состояние
уходит второй маркерной строкой в stdout рядом с `@@w11m-link`:
`@@w11m-inbox {"paused":…,"until":…,"label":"HH:MM"}` (формат — `pauseLine`, разбор —
`tauri-app/src-tauri/src/inbox_pause.rs`; меняется в обоих местах сразу).
Подменю трея `Pause inbox` / `Inbox: paused` / `Inbox: paused until HH:MM`
(пункты `Paused` с галочкой и `10 min`…`240 min`) неактивно при остановленной
службе; галочка «Pause all inboxes (until the service restarts)» в группе
Telegram inbox окна настроек применяется сразу и в YAML не пишется.

**Окно новой сессии для head-session — единственная просьба с ответом.**
`POST /claude-wt/session-new` → `claude-session-new` → `openNewSession`
(`src/claude-wt/session-new.js`, разбор тела — `session-new-helpers.js`). Тело
`{cwd, name, promptFile, sessionId?, permissionMode?, head?, headId?, terminal?, cursor?}`;
ответ сразу после spawn — `200 {ok, action:'spawn', sessionId, name}`, окно не
ждётся. Авторизации на 9722 нет, поэтому защита — `cwd` точным совпадением из
`claudeWt.projects`, иначе 403; кривое тело — 400 (правила те же, что у
обёртки: имя не с `-`, uuid у `sessionId`/`headId`, без `;`/кавычек/`$`/`{}`).
`permissionMode: bypassPermissions` — тоже 400 (решение Стаса 11.11): без
авторизации он открыл бы агента без вопросов любому в сети; остальные режимы
пропускаются.
Код отказа доезжает до http через ключ `httpStatus` в результате команды —
свой ключ, а не `ok: false`, чтобы прежние обработчики ответ не меняли. Шаблон
`claudeWt.launchSession` зовёт `~/bin/claude-wt-new` на pc-virt (живёт в репо
ccfzf) семью позиционными аргументами, пустые — `-`; `cd` и `$SHELL -ic` делает
сама обёртка. Пустой шаблон — 500, а не голый терминал. `claude-session-open`
не тронут.

**Тип проекта (`work`, `home`, свой) ставит пикер из `^K`.** Поле `type` у
записи `claudeWt.projects` (`normalizeProjects`: обрезано, нижний регистр,
пустое — нет поля) едет в файл трекера `projects[].type`, и `type` входит в
`windowsFingerprint`. В `projects[]` файла трекера едут **все** записи с `cwd` —
`cwd`, `name` и `hotkey`/`icon`/`type`, если они есть (`profile` — нет): по ним
ccfzf находит проект-владельца сессии из подкаталога (`projectCwd`), и тип из
`^K` такой сессии ложится на существующую запись, а не новой на подкаталог. Ставит
его команда `claude-project-type` — `POST /claude-wt/project-type`, MQTT
`<base>/claude-project-type` (у пикера — `<mqttBase>/windows/claude-project-type`),
тело `{cwd, type}`, `type: null` или пусто — снять. Ответ — `200 {ok:true, cwd,
type, added, changed}` либо `200 {ok:false, reason}`, как у focus/place;
пикеру хватает файла трекера на следующей публикации. Запись есть по `cwd` —
точечная правка поля (`patchConfigScalar`), записи нет — элемент `{name:
<basename>, cwd, type}` дописывается в конец списка (`appendSeqItem`,
`src/commands/config-list-append.js`); оба пути сверяют разобранный конфиг до и
после и при любом лишнем изменении отказывают, файл тогда побайтно прежний.
Нет секции, пустой или flow-список, flow-запись проекта — отказ: допишите руками.
Зарезервированы `untyped` (подпись секции пикера) и `none` (пункт «снять тип»).
**Цена (решение Стаса 22.11, вариант C):** неразмеченный проект дописывается в
`claudeWt.projects` как есть, без пометки и отдельной карты, а этот же список —
белый список `session-new` выше, и http без авторизации. Значит, любой клиент
сети может сначала поставить тип каталогу, а потом открыть в нём агента.
Отвергнуты отдельная карта `claudeWt.projectTypes` и пометка `typeOnly`.
Оставлен минимум: `cwd` абсолютный (`/…`), без символов `UNSAFE` из
`session-new-helpers.js`, без управляющих символов и сегментов `.`/`..`.

**`focus` и `place` тоже отвечают по существу — для CLI `claude-wt` агента**
(ccfzf, спека пикера 2026-11-22). Отказы у них — `200 {ok:false, reason}`, не
4xx: пикер (`manager_http.rs`) читает только код ответа, и новые отказы в его
статуслайне появиться не должны. `POST /claude-wt/focus {id, raiseOnly:true}` —
«только поднять»: окна нет — `{ok:false, reason:'no window'}`, restore не
зовётся и нового окна нет; с окном — `{ok:true, action:'focus', foreground}`,
где `foreground` — `GetForegroundWindow` после подъёма, до трёх вопросов по
100 мс (после перехода стола фокус приходит не сразу). Ответу самого
`focusTerminalWindow` тут верить нельзя: его медленная ветка говорит `true`,
едва окно существует, даже если Windows фокус не отдала.
`raiseOnly` включается только булевым `true`. Без поля всё по-прежнему: окна
нет — restore (пикер, панель, доска шлют `{id}` без него). Неизвестная сессия
и пустой id — `{ok:false, reason}`. `POST /claude-wt/place` —
`{ok:true, placed}` либо `{ok:false, reason}` (`bad payload`, отказ раскладки,
текст исключения); у `mode: "zone"` в успехе ещё `zone`. Отброшенное ограничителем частоты по-прежнему `429` — пикер
его показывает, — но тело у всех отброшенных `{ok:false, reason:'throttled',
error:'throttled'}`: CLI читает тело и на не-2xx.

**«Непрочитано» едет к демону файлом.** `claude-session-unread` приходит в
служебный процесс, а слоты с `focusedAt` держит в памяти демон — другой
процесс. Правка state-файла из службы не доживала: демон его не перечитывает,
переписывает раз в секунду (растёт `lastSeen`) и публикует в файл окон прежний
`focusedAt`, а пикер берёт максимум отметок — строка оставалась прочитанной.
Поэтому `markSessionUnread`/`markSessionSeen` вне процесса демона
(`intervalId === null`) читают состояние с диска заново и дописывают просьбу
`{at, ids, focusedAt, unreadAt}` в `unread-requests.json` рядом с состоянием;
демон на каждом тике читает его по mtime (`takeUnreadRequests`, как
`window-icons.json`) и кладёт отметку тем же путём, что своя пометка:
`pendingUnread` и (только у «непросмотрено») подавление возвратного фокуса.
Свежий демон просьбы старше своего старта не применяет.

**`pid` окна едет в файл трекера рядом с `app`** (решение Стаса 25.11,
`claude-wt session type`). У WezTerm каждое окно — свой процесс `wezterm-gui`
со своим сокетом `%USERPROFILE%\.local\share\wezterm\gui-sock-<pid>`, и
head на pc-virt печатает в поле ввода ребёнка по ssh именно в этот сокет
(`wezterm cli --no-auto-start send-text`). Берётся `processId` объекта окна —
его уже прочитал `initWindow`, нового вызова за тик нет; дальше едет тем же
путём, что `app` (`trackTitle`), и входит в `windowsFingerprint`. Ноль — pid
неизвестен. В `claude-wt session type` сам менеджер не участвует, и http-маршрута
для произвольного текста нет намеренно (http без авторизации, печать в сессии
из LAN — нет). Единственное исключение — кнопки ответов доски: только с этой
машины, текст в запросе не приходит.

**`unreadAt` — вторая отметка в слоте, и она едет в файл трекера** (решение
Стаса 22.11). Одного отката `focusedAt` пикеру мало: у него своя отметка взгляда
(`seen.json`), складывается она с `focusedAt` по максимуму, и сессия, которую
пикер сам отметил просмотренной, после отката оставалась просмотренной — агент
вернуть её в непросмотренное не мог. Поэтому `claude-session-unread` кроме
отката `focusedAt` (по нему гаснут HA, панель задач и пикер прежней версии)
ставит `unreadAt` «сейчас» — epoch-секунды, как `focusedAt`, — а пикер считает
сессию непросмотренной, пока `unreadAt` новее и своей отметки, и `focusedAt`.
Новый фокус окна снимает её сам (`focusedAt` > `unreadAt`). Обратный ход —
`claude-session-seen`: кроме кнопки панели задач он ставит `focusedAt`
«сейчас» и снимает `unreadAt`, только отметки, окно не поднимается (решение
head 22.11; до него seen состояние демона не трогал вовсе). Значения считает
`sessionMark` в `daemon-helpers.js`. Оба обработчика отвечают результатом
демона (`{ok, ids, focusedAt, unreadAt, requested?}` или `{ok:false, reason}`)
— его читает `claude-wt session unread|seen`; прежде unread отвечал `{ok:true}`
и на отказ. Отказ seen человеку тостом не показывается: «Mark seen» пикера шлёт
его и про сессии без слота на этой машине. `unreadAt` входит в
`windowsFingerprint` и не входит в `signalPrint` — как `focusedAt`.

**Переподключение после обрыва ssh (WezTerm).** У WezTerm нет перезапуска
завершившейся панели, поэтому у терминала с `reconnect: true` в реестре
`claudeWt.terminals` (встроенный wezterm — да, wt — нет: у него свой Enter)
`planWtLaunch` ставит перед ssh-хвостом обёртку
`src/claude-wt/ssh-reconnect.js` (тем же `process.execPath`). ssh вышел с
255 / -1 (снаружи 4294967295) — окно пишет «Соединение потеряно. Enter —
переподключиться»; Enter — команда повтора, любая другая клавиша — выход с 0,
и панель закрывается. Код 0 закрывает как раньше, прочие коды выходят
насквозь — WezTerm держит панель с ошибкой. Повтор — всегда шаблон `launch`
(`ccfzf --session {id} --kiosk`) с id этой сессии: исходная команда
`claude -n` завела бы пустую тёзку, а `launchSession` снова отдал бы первый
промпт. Отсюда условие: обёртка ставится, только когда id известен и шаблон
передаёт его удалённой стороне (`{id}` / `{sessionId}`). `launchNew` для этого
получает придуманный менеджером uuid в `{sessionId}` (`claude -n … --session-id`);
`launchInbox` id не передаёт и остаётся без переподключения. Повтор, упавший
быстрее 15 с (обрыв до первого запроса — транскрипта нет, `ccfzf` ответил
«not found»), предлагает исходную команду. Повтор едет обёртке одним
аргументом base64(JSON argv), правила — `nextStep()` в `reconnect-helpers.js`.
Пикеру (`publishedTerminal`) обёртка не отдаётся: его местные запуски — откат.

## Озвучка вопросов: `POST /claude-wt/say`

**Вопрос сессии звучит на этой машине** (решение Стаса 05.12, проект «Интерактивный
бот claude-wt»). Шлёт `claude-wt say` из ccfzf на pc-virt, только по http
(`claude-say` в `HTTP_ONLY_COMMANDS`, по MQTT — пропуск). Тело `{text, id?,
audio?: {format, data}}`. Ответ — сразу, не дожидаясь звука: `200 {ok:true,
queued:true, position}` (1 — звучит сейчас), отказ — `200 {ok:false, error}`, тело
больше предела — `413 {ok:false, error:'too large'}` до разбора.

- **Есть `audio`** — основной путь: Silero на pc-virt, `mp3` или `wav` в base64, до
  5 МБ после декодирования (`MAX_AUDIO_BYTES`; предел тела `MAX_SAY_BODY_BYTES` ≈
  6,7 МиБ — только у этого маршрута, у прочих предела нет). Формат сверяется с
  подписью байтов. Временный файл — `%TEMP%\windows11-manager-say\`, удаляется
  после проигрывания и после ошибки, на старте службы — всё, что осталось.
  `text` при `audio` только для журнала — пока аудио годится.
- **Откат на SAPI** (решение head 05.12: вопрос должен прозвучать). Аудио кривое
  (формат, base64, подпись байтов, размер) или временный файл не записался, а
  `text` непуст и в пределе — текст читает SAPI, в ответе `fallback: 'sapi', why`.
  Плеер упал при проигрывании — тот же текст читает SAPI в том же месте очереди
  (только журнал: ответ уже ушёл). Кривое аудио без текста — отказ с причиной.
- **Без `audio`** — запасной путь: System.Speech (SAPI) здесь же, текст до 2000
  символов. `splitByScript` режет его по письму: кириллица — `ru`, латиница —
  `en`, цифры, пробелы и знаки прилипают к предыдущему отрезку; текст не
  меняется. Всё читается одним `Speak` с `<voice>` на отрезок. Голоса —
  `claudeWt.say.ruVoices` / `enVoices`, цепочки через запятую, поиск подстрокой,
  затем любой голос языка; умолчания Irina / Zira.

Почему так, а не иначе (пробы на nb 05.12): OneCore (`Windows.Media.SpeechSynthesis`)
знает на nb только русских Irina и Pavel, английского нет, а SAPI — Irina Desktop
и Zira Desktop. Проигрыватель — WPF `MediaPlayer`: без цикла сообщений открывает
mp3 и wav и двигает `Position` ровно до длительности, по ней ловится конец;
`WMPlayer.OCX` без цикла сообщений стоит в `playState` 9 и не играет. Оба —
скрытый `powershell.exe -EncodedCommand` (`windowsHide`), окна нет, фокус не
трогается; скрипты только ASCII, данные — переменными окружения.

Очередь (`src/claude-wt/say-queue.js`) без наложений, по порядку прихода, до 20
сообщений (дальше `queue full`). Выключатель `claudeWt.say.enabled` (умолчание
`true`, вкладка Claude окна настроек, группа Voice questions) читается на каждую
просьбу; выключено — `say disabled`. В журнал `text` идёт длиной и началом,
`audio.data` — длиной (`log-redact.js`). Строки журнала — `say: в очереди #N …`,
`say: прочитано … (voices ru=… en=…)` / `(played N ms)`, `say: не прочитано …`.

## Местные сессии: `claudeWt.features.localSource`

Трекер по умолчанию ведёт только сессии ssh-хоста: индекс заголовков — из
`claudeWt.sessionsFile` (дамп pc-virt на V:), файл окон — в
`claudeWt.windowsFile` там же. Claude, запущенный на самой этой машине, окна
не получал никогда: его заголовка нет в удалённом дампе, а файл окон уезжал
туда, где он неизвестен. `features.localSource: true` (умолчание `false`)
добавляет обе половины, как `features.localSource` у macos-windows-manager:

- индекс читается ещё и из местного дампа `~/.ccfzf.sessions.json` (его
  переписывает ccfzf пикера этой машины) — `sessionDumps` /
  `loadSessionIndexFor` в `sessions.js`; все читатели индекса (демон, view,
  restore, project) идут через них. Кэш дампов — по пути, два дампа друг
  друга не вытесняют. Местный читается без `progressDir` (хуков на Windows
  нет, а проба `activityAt` была бы сетевым stat впустую); его отсутствие —
  не ошибка, в журнал не пишется;
- тёзку выигрывает удалённая сессия (`mergeIndexes`): так трекер вёл себя до
  второго источника; местная тёзка окна не получит;
- файл окон пишется ещё и в `~/.ccfzf/windows/<hostname>.json` — со своим
  отпечатком и сердцебиением, чтобы отвалившийся V: не глушил местную запись;
  на остановке демона убирается вместе с удалённым. Сторож демона смотрит
  по-прежнему только в `windowsFile`;
- местные сессии не восстанавливаются: `claudeWt.launch.args` — запуск по ssh
  на pc-virt, где их нет. Местной считается сессия с каталогом-путём Windows
  (`isLocalCwd` в `restore-helpers.js`, по слоту, а не по дампу): restore на
  старте и снимок их пропускают строкой `local session … skipped`, а
  `resumeClaudeSession` отвечает отказом `action: 'local'`;
- местные сессии получают слоты, а значит попадают туда же, куда остальные:
  строки панели openHASP и сущности HA, раскладки tile/cascade, иконки окон и
  мигание кнопки. Состояния (точка, деньги, контекст) у них нет — хуки
  живут только на pc-virt.

Дедуп окон в слиянии пикера (`merge_states`, целая запись) этим не задет:
строки сессий сливаются по id, а id двух дампов не пересекаются (22.11 на
nb — 0 общих из 91 местной и 501 удалённой), так что одно окно двумя
карточками не приезжает.

## claude-wt polling budget

Three rules keep the once-a-second daemon off the CPU graph; each was paid for once already and must not be re-learned:

- **Never call `getWindows()` in the loop.** It does `OpenProcess` plus an exe-path query for every window in the system (~21-31 ms measured here, commit `96c2584`). The daemon polls `getVisibleWindowIds()` instead (~1-3 ms: `EnumWindows` + `IsWindowVisible`), resolves a hwnd to a process exactly once via `getWindowById()`, and reads titles and bounds only for the handful of Windows Terminal windows.
- **Never read the virtual desktop number in the loop.** `virtualDesktop.GetWindowDesktopNumber()` spawns `VirtualDesktop11.exe`; periodic exe spawns were the source of the parasitic load fixed in 2026-07-14. It is called only when a window is bound to a session, driven by the `bindings` list `step()` returns.
- **Never switch desktops for a window that did not move.** `GoToDesktopNumber()` spawns the same exe, and this one the human sees: Windows paints the desktop-name overlay on every call, whether or not the desktop changed. A `desktop` rule rides along on almost every coordinate move, but `placeWindow()` skips the move when the window already sits there -- so "moved" must be read off the returned `changes` (`movedDesktop()` in `placement-helpers.js`), never off the rule. Taking the rule for the move is what put two `switch 0` overlays (01:20:47 and 01:21:12) on one session opened on the desktop the human was already looking at, 2026-08-27.

**Служба читает сеть только в фоне** (`src/claude-wt/net-reads.js`). Синхронное
чтение сетевого диска останавливает весь процесс: замер 2026-11-30 — занято 14%
времени, до 422 мс подряд. Поэтому тики службы синхронные, но данные берут из
памяти, а диск читает фон на `fs.promises`.
- **Кто.** Фон включает только `startService` (`startNetReads`, до первых
  тиков). Демон, CLI и разовые процессы читают синхронно.
- **Что.** `state.json`, `meta.json`, дамп сессий, каталоги `children` и
  `heads`. Файл трекера для сторожа тоже читает фон, но не в память, а заново
  на каждую проверку (раз в 30 с): по старому содержимому сторож снял бы живого
  демона. Новое сетевое чтение в тике службы добавлять только так. Это
  проверяет `src/mqtt/net-ticks.test.js`: настоящие службы на настоящих
  периодах и ни одного синхронного обращения к сети.
- **Правила одни.** Чтение описано генератором, который через `yield` отдаёт
  операции. Синхронный и фоновый исполнители берут одни и те же правила: сроки
  3 и 15 с, `r+`, `STALE_CONTENT_S`. Менять их только там.
- **Когда.** Первое чтение ключа синхронное, и «файла нет» — тоже результат.
  Дальше фон читает, пока данные спрашивают, у каждого ключа свой период:
  состояния и дамп — раз в секунду, мета — раз в 3 с, каталоги — раз в 5 с.
  Период задаётся при первом запросе ключа и считается в проходах с начала
  чтения: дрожание таймера и ожидание в очереди его не сбивают. Не спрашивали
  дольше `keepMsFor` (минута, но не меньше трёх интервалов HA и доски) —
  забываются. Новый потребитель, который спрашивает реже раза в 20 с, должен
  войти в этот расчёт: иначе его чтения снова станут синхронными.
- **Свежесть.** Срок проверяется раз в период ключа, поэтому фон перечитывает
  за полтора периода до него, но не чаще самого периода. Содержимое состояний
  так читается раз в 2 с, меты — раз в 3 с, дампа — раз в 14 с. При честном
  mtime тик видит новое позже, чем при синхронном чтении, максимум на период
  ключа и время чтения. Списки `children` и `heads` при смене окон могут
  отставать до 5 с, а если нового имени в них ещё нет, иконки и звонок увидят
  его только на следующем полном проходе. Итого до 20 с.
- **Порядок и зависания.** Результат старше применённого отбрасывается по
  номеру чтения, а не по времени: иначе чтение, начатое до `fresh` кнопок
  ответов, вернуло бы старый вопрос. Одновременных чтений не больше трёх,
  считая зависшие: пул libuv (4 потока) общий с DNS. Пока чтение висит,
  отдаётся последнее значение, в логе одна строка `сеть: чтение … зависло`.
- **Разовые команды.** Полный список сессий по команде запрашивать с `oneOff`
  (`claudeWtSessions`), иначе сотни закрытых сессий попадут в опрос.

Window titles are compared in decoration-stripped form (`title-helpers.js`): Claude Code prefixes the terminal title with a status glyph (`✳ ccfzf`) while the ccfzf dump stores the bare summary, so both sides are normalised by the same function.

**There is a second poller now, and it is fine.** `placeWindowOnOpen` (`src/mqtt/autoplacer.js`, gated by `config.placeWindowOnOpen`) runs inside the `mqtt` process, not the daemon, and it polls too -- `getVisibleWindowIds()` every 1500ms, same call the daemon uses, same rule respected: `getWindows()` (~21-31ms) only fires once a new hwnd shows up among the visible ones, never in the loop, and the desktop number is never read in the loop either. So two processes now each poll `getVisibleWindowIds()` on their own timer (daemon at 1000ms, MQTT service at 1500ms) -- a few ms/s per process, not the pattern this rule exists to forbid.

**A third one: taskbar buttons of WezTerm windows.** `src/mqtt/taskbar.js` (also in the `mqtt` process) polls `getVisibleWindowIds()` every 2500ms and resolves each new hwnd's exe once via `getWindowById()`; `getWindows()` and the desktop number are never touched. Only when WezTerm windows are on screen does it read the session index and the `state.json` of their sessions (`claudeWtWindowAgents()` in `view.js`, both loaders cached), and only on a state change does it call the vendored addon (`setTaskbarProgress`, `flashWindow` in `vendor/node-window-manager/lib/windows.cc`). Mapping mirrors `~/.claude/hooks/wt-progress.sh`: active → green bar at 100 (an `active` silent for more than 1800 s comes out of `loadProgress` as `idle` — `settleStale`, the same rule and threshold as `settle_stale` in ccfzf, so every consumer agrees with the picker; the StreamDock answer keys read through `createProgressReader` and still see the raw `active`, so they show no answers or commands there — only «...» opens the busy-turn skills screen, which does type into such a session), question → paused (yellow) at 22 plus an orange light until the window is focused, review not yet seen (`agentSeen`: the window came to the front after the hook's last write, `seenSinceUpdate`) → no bar but an orange light until focused — what wt did on Claude Code's end-of-turn bell (`preferredNotifChannel: terminal_bell` + `bellStyle: taskbar`; WezTerm does not flash on a bell), idle → no bar and the flash left as it was (the hook turns review into idle a minute later via the "waiting for your input" notification, with nobody having looked), everything else → reset. A finished turn with a background command still running (`shell: true` on the session in the ccfzf dump — Claude Code's own `"status": "shell"` in `~/.claude/sessions/<pid>.json`, read by `loadShellSessions()` from the same cached dump as the index) turns review and idle into a green bar at 2 (Stas, 2026-11-16: «зелёная 2%»), the light following the same review/seen/unread rules as without it; active and question are not affected. Its lag is the dump's: ccfzf rewrites it only when `--state` is polled and the dump is over 30 s old, so ≤30 s while the picker is shown, 60 s–8 min while it is hidden (its backoff), 60 s when the machine is idle — plus the 15 s index cache here. A ccfzf without the field reads as no such session. A flash starts once per change of the button's look, never per tick: a repeated FlashWindowEx would light a window the human has just looked at, before `focusedAt` arrives. The light is steady, not blinking (Stas, 2026-11-16): `flashWindow(hwnd, true)` is FlashWindowEx with FLASHW_TRAY and uCount 1, no FLASHW_TIMER* — after one cycle Windows 11 leaves the button orange until the window is activated. A bare FLASHW_STOP does not clear that leftover highlight (it only stops a flash in progress), so `flashWindow(hwnd, false)` starts a timer flash and stops it back to back — that restores the button without activation (nb, 2026-11-16). Because a steady light would also stick on the window the human is looking at, it is not lit when that hwnd is the foreground window (`getActiveWindowId()`, read only on a switch-on). Human marks from ccfzf-picker override all of this except the bar, in any state (Stas, 2026-11-16: «синхронизация на оба состояния»): `claude-session-seen` (`POST /claude-wt/session-seen`, MQTT `<base>/claude-session-seen`, body `{id}`; Shift+click «Mark seen», `claude-wt session seen`) calls `taskbar.dismiss(id)` and puts the light out — review, idle or question; `claude-session-unread` (Mark unread, `claude-wt session unread`) calls `taskbar.markUnread(id)` and lights it — review or idle, even if seen. A mark is `{kind, at}` kept in the service's memory (it owns the light; the daemon's `focusedAt`/`unreadAt` are set separately, see «`unreadAt` — вторая отметка в слоте»), takes effect at once (the call ticks), and holds until the hook writes something newer (`markHolds`/`pruneMarks`); a new finished turn lights as usual. It used to be a plain «dismissed» flag compared against `seen`, and idle's `flash: null` swallowed it: Shift+click a minute after the turn did nothing. Marks are lost on a service restart. A quiet end of turn (`quiet: true` in `state.json`, written by the ccfzf hook on its `feat/quiet-head` branch together with `turnFrom` — human|head|child|peer|notice|wrapper|subagent; Stas's decision 2026-11-26: a head whose turn was started by a child message and ended in review/idle while the child keeps working has nothing for the human) lights nothing: review and idle get `flash: false` — not idle's `null`, so a button lit on review before the hook said quiet goes out — and the bar they would have anyway. `normalizeProgress` trusts `quiet` only in review/idle; no field means the old behaviour. An unread mark beats quiet: the service's own `markUnread` mark, and the slot's `unreadAt` newer than `focusedAt` (`agentUnread` in `claudeWtWindowAgents`) — the latter is what survives the hook's stop write when an agent marks a session unread inside its own turn (`isQuietAgent` in `taskbar-helpers.js`). Quiet also does not put out an answer the human has not seen (head's decision 2026-11-26): the hook writes `loudAt` (unix seconds, the `updated` scale) — the end of the last non-quiet turn, carried over by quiet turns — and quiet affects the button only when the window was focused after it (`focusedAt` ≥ `loudAt`; `agentLoudUnseen` otherwise, `quietHidesButton`). No `loudAt` (older hook) behaves as plain quiet. Since `loudAt` lives in `state.json`, this survives a service restart. The bell list ignores `loudAt`: that turn's bell has already rung. The same rule feeds `hasSignal` in `taskbar-hide-helpers.js`: a quiet review is no signal for a hidden button unless its loud turn is unseen or the session is marked unread. Child sessions go dark in the quiet bell modes (Stas's decision 2026-12-02): with `.wezterm-bell-off` or `.wezterm-bell-children-off` in the profile dir (`bellMutesChildren`, the same flag constants as the bell, two local `existsSync` per tick), the end of a child's turn — review and idle — gets `flash: false`, so an already lit child button goes out on the next tick and lights again once the mode is back to `all` (unseen review only; idle stays dark). The child rule is `childHidesButton` in `taskbar-helpers.js`, ORed into the `quiet` argument of `taskbarLook`; question, active, the `shell` bar and the cache-warn blink are untouched, and an explicit unread beats it — the service's `markUnread` mark and the slot's `agentUnread`. A child is whatever `createChildIds` (`src/claude-wt/child-ids.js`) says, one instance shared with the StreamDock board and the Home Assistant export in `service.js` (both apply the same rule through `quietChildSession`, see «Доска StreamDock») and asked only while muted: the children dir plus fresh registry entries — any session with a record there, a nested head (coord) included, and an orphan whose head died until `head adopt --release` removes the record, exactly as for the bell. Fail-open: an empty or never-read list mutes nobody. Hiding buttons (`taskbar-hide.js`, `hasSignal`) does not look at this mode. Windows Terminal windows are skipped: wt draws the same from OSC 9;4 itself. Reset happens on start (the tray kills the service, so `stop()` may never run) and on `stop()`.

**One more: the long poll of the StreamDock slots** (`GET /claude-wt/slots?wait=`, coord's decision 2026-12-09, «1a»). While a plugin request is held, the slots watcher (`createAnswersWait` with `checkMs = rebuildMs = SLOTS_REBUILD_MS`, 2000ms, in the `mqtt` process) calls `dock.frame()`; that goes through `refresh()`, which reads the sessions (`claudeWtSessions()`, so `getWindows()` and the network) no more often than `streamdock.interval` (3 s on nb). The rate is the same as the plugin's former poll every 2 s, so the budget does not grow; with no request held there are no timers at all. The desktop number is never read live (it comes from `slot.desktop` in the state file).

**A fourth one: window icons.** `src/mqtt/window-icons.js` (the `mqtt` process too) sets `WM_SETICON` on claude terminal windows of both wt and WezTerm: every session gets its project's `projects[].icon`, else the icon of the project's wt profile from `claudeWt.windowIcons.profiles` (the project is looked up by exact match on the dump's `projectCwd` when ccfzf names an owner other than the session's own directory — a git worktree, a subdirectory, a submodule — else on the session's `cwd`; `badges` follow the same key, and so does the terminal profile when a session is raised by id: `resumeClaudeSession`, restore, snapshot restore, via `loadProjectOwnersFor` in `sessions.js`; a dump without the field behaves as before) (no built-in map: project icons are private pictures and third-party logos, so the live config names them by absolute path; only `icons/head-badge.ico` ships in the repo). A head session (mark file `<sessionId>.json` in the heads dir, by default `.ccfzf/heads` next to `claudeWt.sessionsFile`) gets the same project icon plus `claudeWt.windowIcons.head` (empty — `icons/head-badge.ico`, an org chart in a blue circle, Stas's decision 2026-11-17, replaced the crown) as a badge in the bottom right corner of its taskbar button — `ITaskbarList3::SetOverlayIcon` via `setOverlayIcon(hwnd, path, description)` in the vendored addon, loaded at the small icon size (`SM_CXSMICON`) — when `windowIcons.headMode` is `badge` (default, Stas's decision 2026-11-16); `icon` puts the head icon in place of the window icon as before. The badge shows only on the taskbar button (not in the title bar or Alt+Tab) and only with Windows' "Show badges on taskbar apps" on. The same badge slot takes title rules, first match wins, regex on the window title after the zellij/WezTerm prefixes are stripped: `claudeWt.windowIcons.badges` (`{match, icon}`, all sessions, Stas's decision 2026-11-26) beats the head badge — a coord session (`^co-`) is a head too, and its own badge (`icons/coord-badge.ico`, a white four-point star in an orange circle) is the only way to tell it from a head on the taskbar; then the head badge in `badge` mode; then the project's `projects[].badges`. Above the title rules sits the vendor badge: `claudeWt.windowIcons.vendorBadges` (`{codex: '<path .ico>'}`, head's decision 2026-12-03) by the dump row's `vendor` field, not by title — a codex window gets it (`vendor` in `claudeWtWindowSessions`, only on codex rows); no key — no badge, no path in code. Order: explicit from the agent → vendor → `windowIcons.badges` → head badge → `projects[].badges`. An explicit badge from the agent (`claude-wt window badge`, `data/session-icons.json`) beats them all. None of the rules touch the main window icon. A regex that does not compile is skipped with one warning per pattern (`window icons: кривой регэксп в windowIcons.badges: …` / `… в badges: …`), the other rules keep working. An addon built without `setOverlayIcon` falls back to `icon` with one warning. Explorer keeps its own copy of the badge, so it outlives a killed service: the first full pass after start clears the badge on every terminal window that should not have one. Explorer drops badges when it restarts: the service watches the taskbar hwnd (`getTaskbarWindow()`, one `FindWindow(Shell_TrayWnd)` per tick) and sets badges again at once and on the next full pass; the addon recreates its cached `ITaskbarList3` for a new taskbar too. A failed set is not recorded, so the next full pass retries it. It polls `getVisibleWindowIds()` every 3000ms with the same once-per-hwnd exe check, and asks for the session index and the heads dir listing only when the set of terminal windows, their titles, the icon settings or the taskbar change, plus every 15s to notice a new head mark. These are requests to memory: in the background the dump is checked once a second and the heads dir is listed every 5 s (`net-reads.js`). The HICONs belong to the service process (`setWindowIcon` in the vendored addon caches them for its lifetime): after a service restart every window gets its icon again, and `stop()` removes icons and badges. The settings window (Claude tab) edits `windowIcons.enabled`, `windowIcons.head`, `windowIcons.headMode` and `projects[].icon` (write key `projectIcons`, patched by index in the YAML list); the service picks the change up by config mtime. The decision (sessionId → absolute path of the window icon — never the badge, so a head in `badge` mode carries its project icon and the picker shows that; `''` for none, `{}` when disabled) is also written, only on change, to `window-icons.json` next to `claudeWt.statePath` (local disk); the claude-wt daemon reads it by mtime each tick and publishes it as `windows[id].icon` in `claudeWt.windowsFile` for ccfzf-picker. The daemon does not read the heads dir itself: that would be a network poll in its 1 Hz loop. Rows without a window — ccfzf-picker's history and project rows — get their icon from the same file another way: the daemon itself resolves `iconFor` without the head branch per `claudeWt.projects` entry (`projectIcons` in `window-icons-helpers.js`, absolute path, `REPO_ROOT` shared with the service) and publishes it as `projects[].icon`; every entry is published, a project without a hotkey without a `hotkey` key (an older ccfzf drops entries without a hotkey or icon silently). The head icon goes top-level as `headIcon` (absent when there is none) for a closed head session — only in `icon` mode; in `badge` mode it is absent and ccfzf-picker falls back to the project icon by cwd. Both are empty when `windowIcons.enabled` is false, and both are part of `windowsFingerprint`.

**A fifth one: the WezTerm bell children list.** `src/mqtt/bell-children.js` (the `mqtt` process) writes `%USERPROFILE%\.wezterm-bell-children` for the `bell` handler in `wezterm/wezterm.lua`. The bell mode is two flag files in the same profile dir, set by ccfzf-picker's bell button (contract with its `wezterm_bell.rs`, Stas's decision 2026-11-25): `.wezterm-bell-off` — nobody rings; else `.wezterm-bell-children-off` — child sessions (any session with a head: `session-spawn`, `head adopt`, coords, grandchildren) stay silent; else everybody rings. The list file is `# wezterm-bell-children <unix seconds>` followed by one title key per line — the key of a terminal window whose session is a child, by `bellTitleKey` in `src/claude-wt/bell-children-helpers.js`: trim, drop WezTerm's `[Z] ` / `[i/n] `, zellij's `<session> | `, a leading run of status glyphs (explicit code point table `GLYPH_RANGES`, the same `BELL_GLYPHS` table in the lua; not `\p{S}`, which Lua lacks) with the whitespace after it; whitespace is ASCII only, like Lua's `%s`. The rule is mirrored in `bell_key()` in the lua; `wezterm/bell-title-cases.json` is the shared fixture table, `src/claude-wt/bell-lua.test.js` runs the real handler under a stubbed `wezterm` module when a Lua 5.4 binary is around (`LUA=` or `lua5.4`/`lua` on PATH; skipped otherwise), and `bell-children-helpers.test.js` checks the flag names, the header and the glyph table against the lua text always. Children are sessionIds from `.ccfzf/children` next to `claudeWt.sessionsFile` (file listing only, via `claudeWtHeadIds`) plus `child-registry.js` (a `session-new` child with its hwnd, before SMB and the daemon catch up; an entry is trusted for 10 minutes only, its hwnd only while no other session owns that window — a child released by `head adopt` leaves the children dir, while the registry keeps entries for a week); the window is found by sessionId and its raw title is keyed, so a renamed child follows. A key is listed only when every terminal window with that key is a child — a head with the same title as its child keeps ringing. Budget: `getVisibleWindowIds()` every 3000ms plus reading the small local registry; the session index and the children dir are asked for only when windows, titles or the registry change, plus every 15s, and come from memory (in the background the dump is checked once a second and the children dir is listed every 5 s, `net-reads.js`). Fail-open is the design: the file is rewritten on change and at least once a minute (the timestamp is the expiry, Lua has no mtime); the lua trusts it for 300s, so a dead service lets everybody ring within five minutes; a failed recompute stops the heartbeat; `stop()` and `claudeWt.enabled: false` delete the file; any error in the lua handler rings. A second list of the same format, `%USERPROFILE%\.wezterm-bell-quiet` (`# wezterm-bell-quiet <unix seconds>`, same `bellTitleKey`, same 300 s trust and 60 s heartbeat), names the windows of quiet sessions (see the taskbar paragraph above); the lua mutes a window from it in every mode — `.wezterm-bell-off` mutes everything anyway. It is written by the taskbar tick (`src/mqtt/taskbar.js` via `createBellQuietWriter` in `src/mqtt/bell-quiet.js`, keys by `bellQuietKeys`: a key is listed only when every WezTerm window with it is quiet), not by a loop of its own: that tick already holds the agents of the WezTerm windows. A failed tick, `stop()` and an addon without taskbar control delete the file at once instead of letting it expire — a key stuck in the list would mute the bell of the next question. Each bell writes one line to the WezTerm log (`bell play|mute (<why>): <key>`), which is how the moment Claude Code rings is checked.

**What brings a button back after `deleteTab` (measured on nb, 2026-11-24).** `deleteTab(hwnd)` / `addTab(hwnd)` in the vendored addon are `ITaskbarList::DeleteTab/AddTab`. Explorer does not forget a `DeleteTab` on its own: in four minutes of poking, only an explorer restart put the buttons back. Setup: one throwaway WezTerm window and one throwaway Windows Terminal window with two tabs, both with titles driven from inside the terminal (a `title` loop in cmd; WezTerm ignores the title a local PowerShell sets, but takes cmd's). Every call ran in the human's session through a `schtasks /ru <user> /it` task. Buttons were read before and after each step with MSAA (`IAccessible` children of every `MSTaskListWClass`): managed UIA sees no task buttons on this taskbar. Overlay and progress were checked on screenshots of the taskbar strip. nb runs the classic vertical, labelled taskbar (`MSTaskSwWClass`/`MSTaskListWClass`, combine when full, buttons on the taskbar where the window is), and the table holds for that taskbar. The stock Windows 11 XAML taskbar was not measured.

| Step after `deleteTab` (both terminals) | Button |
|---|---|
| `deleteTab` itself | `true`, button gone; stays gone after the calling process exits |
| No-op, several `schtasks` runs (each opens a console window that takes focus) | stays hidden |
| `setOverlayIcon`, `setTaskbarProgress` (normal and paused), `setWindowIcon` (`WM_SETICON`), `flashWindow(on)` on the hidden window | all return `true`, stays hidden |
| Title change from inside the terminal | stays hidden |
| wt tab switch (`wt -w <name> focus-tab`, window title follows the tab) | stays hidden |
| Activation (`SetForegroundWindow`) | stays hidden |
| Minimize/restore, with and without activation (`SW_SHOWMINNOACTIVE`/`SW_SHOWNOACTIVATE`, `SW_MINIMIZE`/`SW_RESTORE`) | stays hidden |
| `SW_HIDE` then `SW_SHOW` | stays hidden |
| Virtual desktop switch and back (`VirtualDesktop11.exe switch:1`, `switch:0`) | stays hidden |
| Window moved to the other desktop and back (`gd:N MoveWindowHandle`) | stays hidden |
| Window moved to another monitor and back | stays hidden |
| Explorer restart (the `Shell_TrayWnd` owner killed, shell came back by itself) | **back**; `getTaskbarWindow()` changed |
| `addTab` on a hidden window | `true`; back, at the **end of its app group**, not in its old place |
| `addTab` on a shown window, with an overlay and a paused bar on it | `true`, no-op: the button keeps its place, the badge and the bar stay |
| Overlay and progress set while hidden, then `addTab` | the new button has neither |
| Overlay and progress set on the shown button, then `deleteTab` + `addTab` | both gone |

**Decision: `reapplyEveryTick = false`; re-hide on a taskbar hwnd change plus every 60 s.**

Of the measured events, only an explorer restart brings a button back. Re-hiding therefore runs on two triggers:

- **Taskbar change.** When `getTaskbarWindow()` changes, the taskbar-change handler treats every hidden window as unknown and hides it again. This is the same signal `window-icons.js` uses for badges.
- **Safety net.** Every hidden window is hidden again once per `TASKBAR_REHIDE_MS` = 60 s. This covers the events listed as not measured below. `DeleteTab` is idempotent and cheap, so the extra call costs nothing visible.

Explorer's answers cannot tell the caller whether a button is hidden: overlay, progress, icon and flash all return `true` on a hidden button, and what they set is lost. That has three consequences:

- The module keeps its own hidden set.
- Decorating a hidden button needs no special casing: the call succeeds without errors or log noise and has no effect.
- After `addTab` the module re-applies the badge and the progress bar by marking the window unknown in `window-icons.js` and `taskbar.js` (their `resync`), because the new button starts clean.

`deleteTab` outlives its caller, and the tray kills the service without running `stop()`. Buttons hidden by a killed instance would stay hidden with nobody tracking them. So the first pass after start must `addTab` every terminal window it does not want hidden. That is safe: `addTab` on a shown button changes nothing, decorations included.

Side note: `VirtualDesktop11.exe /GetDesktopFromWindowHandle` once answered "Window to handle … not found" for both hidden windows while a shown window resolved. That was a few minutes after `deleteTab`, right after the `SW_HIDE`/`SW_SHOW` step, so the cause was not isolated. After a desktop switch the same hidden windows resolved and `MoveWindowHandle` worked. Treat a desktop lookup for a hidden window as unreliable.

Not measured:
- a real Claude session window (the service's calls on one were reproduced directly instead);
- a human Alt+Tab or click;
- a terminal recreating its window (that gives a new hwnd, and a new hwnd gets a new button anyway);
- monitor connect/disconnect and docking, DPI changes, lock/unlock, sleep/resume. Whether any of these brings buttons back is unknown. It is also unverified whether they change the `getTaskbarWindow()` hwnd: secondary taskbars can be recreated, and explorer may rebuild a taskbar while the primary hwnd stays the same. The hwnd-change trigger may therefore miss them, and the 60 s re-hide is what closes that gap.

Rebuilding the vendored addon on Windows (after a change in `lib/windows.cc`): the running node processes keep `build\Release\addon.node` loaded, so move it aside first (`move /y addon.node addon.old.node`, renaming a loaded DLL is allowed), then `node-gyp configure --msvs_version=2022` (only if the generated project points at a missing Visual Studio) and `node-gyp build` from `vendor\node-window-manager`, using npm's bundled `node_modules\npm\node_modules\node-gyp\bin\node-gyp.js`. Restart the tray afterwards so its children load the new build. `deploy-pc.sh` does these steps itself in its "native addon" step, which runs after the pull and before the tray build (skipped with `--no-build`): it rebuilds when any `lib\*.cc` or `binding.gyp` is newer than `build\Release\addon.node` or the addon is missing, and always with `--addon` (refused together with `--no-build`). A freshness check that gives no clear answer stops the deploy instead of counting as fresh. The step runs `node-gyp configure` only when `build\addon.vcxproj` is missing or older than `binding.gyp`, and checks that the new file loads with `require`. A failed build is retried once after clearing `build\Release` except `*.old*.node`. If that fails too, the previous `addon.node` goes back in place (its old mtime makes the next deploy try again) and the deploy stops with exit 1 before the tray is touched. Switching branches gives the sources a new mtime, so deploying master after a branch that changed `.cc` rebuilds the addon once more, which is expected. On 2026-11-24 and 2026-12-07, before this step existed, the addon was rebuilt by hand. The manual steps above are still the way to rebuild outside a deploy. If linking stops with `LNK1103: debugging information corrupt` on `windows.obj`, the incremental link-time data is stale: delete `build\Release\addon.iobj`, `addon.ipdb` and `build\Release\obj\addon\**\*.obj`, then build again. That happened on nb, 2026-11-24, with no code problem behind it. On 2026-12-07 that was not enough (LNK1103 again): what worked was deleting everything in `build\Release` except the moved-aside, still loaded `addon.old.node` — `addon.exp`, `addon.iobj`, `addon.ipdb`, `addon.lib`, `addon.pdb` and the whole `obj` folder.

**Who returns a hidden button.** `src/mqtt/taskbar-hide.js` hides the taskbar buttons of stale Claude terminal windows (the set comes from ccfzf-picker via `claude-taskbar-hide` / `POST /claude-wt/taskbar-hide`, explicit marks from `claude-window-taskbar`) and is the only owner of the hidden state, so it is also the only one that puts buttons back: the start pass calls `addTab` on every terminal window that should not be hidden (the tray kills the service without `stop()`, and `DeleteTab` outlives its caller), `stop()` shows everything it hid, and `showAll()` does the same on request — the tray item «Show all taskbar buttons» runs `claude-wt taskbar-show-all`, which POSTs `/claude-wt/taskbar-show-all` to the running service. Before its `child.kill()` («Stop service» and «Exit», both through `stop_mqtt_state` in `lib.rs`) the tray runs `claude-wt taskbar-release` and waits for it at most 2 s: `POST /claude-wt/taskbar-release` makes the service `release()` — return every hidden button and every terminal button, keep the explicit marks and the set, and hide nothing more until it is restarted, when the start pass hides by the marks again. Because release switches hiding off, it is guarded three ways: it is http-only (`HTTP_ONLY_COMMANDS` in `service.js`; an MQTT publish to `<base>/claude-taskbar-release`, retained or not, is logged as a warn and dropped); the CLI sends `{startedAt}` (the start of its own process, `performance.timeOrigin`), and a service started later refuses it (`stale release: service started after the request`; no finite `startedAt` gives `need startedAt`), so a release that outlived the tray's wait cannot switch off a freshly started service; and a released service says so: `statusOf` answers `released (restart the service)`, the `claude-taskbar-hide` reply carries `released: true`, and the first set after release logs one warn. Both CLI commands fall back to the addon when the service does not answer (connection refused or no reply in 1.5 s, not an error reply): they call `addTab` on every visible terminal window directly (`returnTerminalTabs`, the same selection as `terminalWindowsOf`) and say so; the marks stay on disk. So a release that misses the tray's 2 s still heals — the CLI finishes after the kill and finds nobody listening — and «Show all taskbar buttons» works with the service down. The case left over is a service that died on its own and was not restarted: buttons stay hidden until someone runs that tray item (or the CLI) or explorer restarts. A window that reappears (new hwnd, or the old one back in the set of visible terminals) is shown again as a new button and gets its icon, badge and progress bar through `resync`. The picker's set expires in the service after `TASKBAR_HIDE_TTL_MS` = 20 min and is then treated as empty (every button comes back): the picker repeats it every 5 min, its backoff while hidden is up to 8 min, so silence longer than that means the picker is gone or the machine was off, and buttons nobody keeps hidden must not stay hidden forever. The log gets a line only when the count of the set changes. A minimized window that only the picker's set wants hidden is hidden once it has stayed minimized for `MINIMIZED_HIDE_DELAY_MS` = 60 s in a row (Stas, 2026-11-24: «прятать через минуту после сворачивания»), counted from the service's first sight of it, so a restart restarts the minute; explicit `hide` marks and windows that are not minimized are hidden at once, and a hidden button stays hidden while the window stays minimized. A window restored after being minimized is not hidden by the set (a hidden one gets its button back on that tick) until a set newer than the restore arrives: the old set was computed while the window was minimized.

## Раскладки claude-place

Просьба `claude-place` раскладывает окна сессий Claude плиткой или каскадом.
Имена команды, форма тела (`{"mode": "tile"|"cascade", "ids": [...]}`, json-строка,
голое слово) и правила раскладок взяты у `macos-windows-manager` **как есть** —
кнопки в ccfzf-picker и на панели openHASP одни на все хосты, и разойтись с
маком в разборе одного топика значит отлаживать сразу на двух машинах. Меняя
что-то здесь, меняйте и там (`crates/mwm-core/src/{layout,request}.rs`).

- Вся арифметика — `src/claude-layout-helpers.js`, чистая и с юнит-тестами.
  Там же правятся `COL_PX` (ширина знака) и `CHROME_PX` (рамка и полоса
  прокрутки): оба заведомо приблизительны и меряются на живой машине.
- Всё, что ходит наружу, — `src/claude-layout.js`: зоны, мониторы, сессии,
  движение окон через `placeWindow()`. Команда зарегистрирована в общей карте
  (`src/commands/claude-commands.js`, `src/commands/build.js`), поэтому её
  видят и MQTT, и HTTP-транспорт разом; отладка без брокера —
  `node src/index.js claude-wt place tile|cascade`.
- **Плитка идёт по зонам FancyZones**, а не по своей сетке: зоны уже нарисованы
  человеком, и делить монитор второй раз — значит спорить с ним. Список зон —
  `claudeWt.tileZones`, пары `{ monitor, position }` в той же форме, что у
  `rule.fancyZones` (см. `config.example.yaml`):
  ```yaml
  tileZones:
    - { monitor: 1, position: 6 }
    - { monitor: 1, position: 7 }
  ```
  Порядок списка задаёт порядок окон. Окон больше, чем зон, — лишние достаются
  последним зонам и делятся в них по высоте; окон меньше — хвост зон остаётся
  пуст.
- Откат на свою сетку (порт маковской, колонки по 80–120 знаков) целиком
  живёт в `resolveZones()`, и причин у него ровно две: `claudeWt.tileZones` не
  задан или пуст, либо зона не разрешилась в прямоугольник. Обе дают
  `zones = []`, и дальше `arrange()` уходит на `tileGrid`. Откат пишет строку
  `warn` с причиной — тихий откат прятал бы протухший `editor-parameters.json`
  (известная болезнь, см. «Known issues» выше), и окна вставали бы не туда без
  единого следа в журнале. Исключение — каскад с незаданным `tileZones`: своей
  сетки у каскада нет вовсе, он всегда считает от рабочей области, так что
  откатываться там не на что и предупреждать не о чем, строка не пишется.
  Когда зона задана, но не разрешилась, хвост предупреждения зависит от
  режима: у плитки «считаю своей сеткой», у каскада — «раскладываю по рабочей
  области главного монитора» (своей сетки у него по-прежнему нет). Если
  раскладка выглядит протухшей — сюда и смотреть первым делом:
  `editor-parameters.json` обновляется только при открытии редактора зон
  (Win+Shift+`) или после полной перезагрузки, перезапуска PowerToys не
  хватает.
- Рабочая область (`layoutWorkArea()`, `MONITORINFO.rcWork`) — отдельная вещь
  от отката на сетку: она нужна каскаду и запасной сетке, а плитке по уже
  разрешённым зонам не нужна вовсе (`tileByZones()` её даже не принимает). Не
  нашёлся монитор по зоне или главный монитор — каскад и запасная сетка
  отказываются с причиной «не найден монитор для раскладки», всегда со
  строкой `warn`. Плитку по уже разрешённым зонам это не касается вовсе:
  `layoutWorkArea()` для неё вообще не зовут (`arrangeClaudeWindows()`,
  `mode === 'tile' && zones.length`), а не зовут и заглушают её warn —
  иначе даже безобидный промах точки первой зоны мимо монитора писал бы
  сюда ложные строки про «считаю по главному» или «область вырождена»,
  хотя плитка ляжет ровно в зоны и никакого отката не будет.
- Каскад считает от рабочей области (монитор первой зоны, иначе главный), зон
  он не касается.
- **Свёрнутые окна зоны не занимают.** `pickWindows()` отсеивает их до
  раскладки (`isMinimized()`, порог x < -10000 — Windows паркует свёрнутое окно
  на -32000). `placeWindow()` свёрнутое и так пропускал, но прямоугольник ему
  уже был отдан: из четырёх сессий с одной свёрнутой три видимых делили четыре
  зоны и оставляли дыру. Так же поступает `macos-windows-manager`.
- **Каждый рабочий стол раскладывается сам по себе.** Окна группируются по
  `session.desktop` (`groupByDesktop()`), и каждая группа получает свою сетку
  зон с нуля: два окна на столе 1 займут две первые зоны, три окна на столе 2 —
  три первые. Прежде список шёл общим, и окна чужого стола съедали зоны у окон
  текущего — дыры оставались на обоих. Номер стола берётся из слота claude-wt и
  не стоит ни одного запуска `VirtualDesktop11.exe`; окно без номера (слот пуст,
  `claudeWt.desktop` выключён) считается своим и идёт в текущую группу.
- **Поднимается и фокусируется только текущий стол.** `bringToTop()` окна с
  чужого стола уводит туда всю оболочку, и раскладка двух столов превращалась в
  чехарду переключений. Окна чужих столов расставляются молча и поднимутся сами,
  когда человек к ним переключится; в итоговой строке журнала появляется
  разбивка `(столы: 2 — 3, 1 — 2)`, отвечающая на вопрос «почему поднялись не
  все». Текущий стол определяется по слоту активной сессии, и лишь когда
  активное окно не сессия — единственным за всю раскладку запуском
  `VirtualDesktop11.exe`.


## Окна head и детей по зонам

Head-сессия открывает детей через `POST /claude-wt/session-new`, и окно
ребёнка встаёт в основную зону монитора head; `claude-place group` собирает
группу «head + дети». Спека —
`docs/superpowers/specs/2026-11-11-claude-wt-head-zones-design.md`, чистая
арифметика — `src/claude-wt/head-zones-helpers.js`.

- **Две нумерации мониторов, и `headZones` живёт в нумерации кода.** Номер
  монитора — индекс в `getSortedMonitors()` плюс 1 (сортировка по
  `monitorsSize`), тот же, что у `tileZones` и `rule.fancyZones`. Сырой порядок
  `editor-parameters.json` с ним не совпадает: на popstas-nb сырой — 1
  ноутбук, 2 правый, 3 вертикальный, а в коде 2 — вертикальный, 3 — правый.
  Проба 2026-11-12: раскладка Стаса — `{1: [3, 4], 2: [1, 2], 3: [1, 4]}`,
  зоны 1 и 4 монитора 3 перекрываются на 364 px. Ключи — целые, JS перебирает
  их по возрастанию, поэтому «первый монитор» — наименьший номер, а не первый
  в YAML.
- **Зоны `headZones` разрешаются без отката и только на живых мониторах**
  (`src/claude-wt/head-zones.js`, `resolveHeadLayout`). `fancyZonesToPos(…,
  { positionsFallback: false })`: откат через `positionsMap` у правил
  размещения положил бы зону отключённого монитора на другой экран. Монитор
  из `editor-parameters.json` берётся, только если центр его прямоугольника
  лежит на одном из `getWindowsMonitors()` — файл живёт до открытия редактора
  зон и помнит отключённые мониторы. Кэш на 60 с (трекер зовёт это каждый
  тик), а одна и та же причина отказа пишется в журнал один раз, пока набор
  причин не сменится.
- **Окно ребёнка ставит `session-new`, по хуку `place` у `focusSpawnedWindow`**
  (`src/claude-wt/child-place.js`). С `headId` или `zone` хвост всегда идёт по
  имени сессии, курсор — только откат: нет плана (зоны не разрешились, окна
  head нет, монитор head не в `headZones`) — `warn` и старая дорога
  `placeSpawnedWindow`. Кто «свои дети», знает местный реестр
  `claude-wt-children.json` рядом со `statePath` (`child-registry.js`), а не
  `~/.ccfzf/children` по SMB: брат, открытый секунду назад, там ещё не виден.
  Хвосты идут очередью по одному, иначе два ребёнка подряд посчитали бы одно
  `k`. Head не двигается никогда, чужие окна — тоже. Окно встаёт на стол head
  (`rule.desktop`). **Окно ребёнка head никогда не берёт фокус (решение Стаса
  04.12)**, на любом столе и на откате `placeSpawnedWindow`: хвост идёт с
  `raise: false`, откат ставит окно `isBulk` (без `bringToTop()`), `place`
  отвечает `{ focus: false }` всегда. Если фокус всё же отдали ОС или терминал,
  он возвращается окну, активному до spawn (`restoreFocus` в `session-new.js`,
  строка `session-new <имя>: фокус возвращён <hwnd>`). `free` не делит зону
  самого head, пока есть другие варианты.
- **coord встаёт в зону head, под head (Стас 07.12, как в раскладке группы).**
  coord узнаётся по имени `co-…` (`isCoordName` в `head-zones-helpers.js`,
  константа: соглашение head-session, а не правило значка из
  `windowIcons.badges`). Правило действует в любом `childPlacement`, явная
  `zone` важнее. Head в основной зоне — coord в неё целиком; head вне основных
  зон — первая зона пары его монитора (`pickCoordZone`); монитор не в
  `headZones` — общее правило режима, `warn`. Строка журнала — `зона m:p
  (coord, под head)`. По глубине под head его кладёт `session-new` **после**
  `restoreFocus`: `placeWindowBelow(coord, head)` — `SetWindowPos` с
  hWndInsertAfter = head, `SWP_NOMOVE|SWP_NOSIZE|SWP_NOACTIVATE|SWP_NOOWNERZORDER`,
  в вендорном аддоне. Прав на передний план он не просит, в отличие от
  `bringToTop()` (проба на nb 07.12: из процесса без переднего плана окно встало
  сразу под заданным, активное окно не сменилось; `HWND_TOP` из такого процесса
  выше активного окна не поднимает). Если coord после `restoreFocus` всё ещё
  активен (фокус вернуть некуда), вниз его не кладут — строка `coord активен —
  под head … не кладу`: окно над head лучше ввода в невидимое окно. Head
  поверх всех (`WS_EX_TOPMOST`) — вставка пропускается: она сделала бы
  topmost и coord. Аддон, собранный до функции, — `warn` `аддон собран без
  placeWindowBelow`, окно стоит в зоне без z-order. Удалось — строка
  `session-new <имя>: под head <hwnd>`. coord не входит в стопку других детей
  своего head: обычный ребёнок его не двигает и не ужимает, для `free` его зона
  занята, как чужая. Узнаётся брат-coord по `name` записи реестра (пишется с
  07.12), иначе по заголовку из дампа. Дети coord (head = coord в зоне head)
  уходят по `stack` во вторую зону пары сами. Поздних подъёмов нет: демон
  переносит окно с `bringToTop()` только на смене заголовка при слоте с другими
  координатами, а слот нового coord заводится по месту, где он встал.
- **Spawn по проекту head: второй проход session-new** (решение Стаса 12.11,
  спека `2026-11-12-head-hierarchy-and-spawn-cwd-design.md`). `cwd` из
  `claudeWt.projects` проходит как раньше. Иначе нужны `headId` с окном на этой
  машине, `headCwd` в списке или строго под `claudeWt.childCwdRoot` и `cwd`
  строго под корнем после `path.posix.normalize` (сравнение с `root + '/'`).
  Живость head проверяется последней — она читает сессии. Профиль терминала —
  от своего проекта из списка, иначе от `profileCwd` из запроса, иначе
  глобальный. Корень уходит обёртке переменной `CCFZF_CHILD_CWD_ROOT` через
  `{childCwdRoot}` и только при проходе по корню: проект из списка может лежать
  вне корня, и проверка обёртки по `pwd -P` ему бы отказала. Восьмого
  позиционного аргумента нет нарочно — старая обёртка требует ровно семь.
- **`claude-place group` — своя дорога, мимо `tileZones`**
  (`src/claude-wt/group-layout.js`, развилка в начале
  `arrangeClaudeWindows`). Иерархию знает пикер, фокус — эта машина: пикер
  шлёт все группы и подсвеченную строку, менеджер берёт **первую** группу с
  `selected`, иначе первую с сессией активного окна (пикер кладёт группы от
  самого глубокого head) и **поднимается к группе корня**: пока head найденной
  группы стоит ребёнком в другой группе, берётся та (`pickGroup`, решение
  Стаса 06.12.2026 — tile с любой сессии дерева раскладывает всё дерево
  корня). Монитор — **текущий**: окно выбранной сессии, с хоткея — активное
  окно (если это окно сессии); нет окна, оно свёрнуто или монитора нет в
  `headZones` — монитор окна head. Head — в первую зону пары этого монитора
  (и он вне `headZones` — наименьший из них, `warn`), дети стопкой во вторую,
  свёрнутые пропускаются, ребёнок с другого стола едет на стол head. Голое
  слово `group` (панель, CLI) — отказ «группы не переданы» с уведомлением.
  **coord в группе** (решение Стаса 27.11): прямой ребёнок, у которого в
  `groups` есть своя группа (его id первым) или чьё имя `co-…`
  (`isCoordName`, Стас 07.12: coord без детей тоже coord), — coord. Он встаёт в первую зону
  вместе с head, под ним (ставится и поднимается раньше head), а его дети
  (внуки head) — в стопку второй зоны после прямых детей head
  (`groupMembers` в `head-zones-helpers.js`). Глубина один уровень: группа
  внука не разворачивается. Свёрнутый coord пропускается, его дети — нет.
  Фокус — прежнее правило, поэтому coord над head оказывается в одном случае:
  активное окно и есть coord. На чужом столе подъёма нет вовсе, и тогда
  порядок coord и head по глубине не гарантирован. Нажатие из окна coord
  раскладывает группу корня (см. выше), а не группу coord.
  Отладка без пикера — `POST /claude-wt/place` с тем же телом или
  `node src/index.js claude-wt place '<json>'`.
- **`claude-place zone` — одно уже открытое окно в зону FancyZones**
  (`src/claude-wt/zone-place.js`, развилка там же). Тело `{"mode": "zone",
  "id": "<sessionId>", "zone": {"monitor": 3, "position": 1}}`, номера — целые
  от 1, монитор в нумерации FancyZones (та же, что у `headZones`). Просит его
  CLI агента `claude-wt window place <session> --zone m:p` (ccfzf). Зона **не
  обязана быть в `headZones`**: хватает того, что она есть в раскладке
  FancyZones подключённого сейчас монитора (`resolveZone` в `head-zones.js`,
  без отката через `positionsMap`). Плата: поля `monitor/zone/slot` трекера
  считаются по основным зонам, и окно в зоне вне `headZones` трекер покажет
  основной зоной, в которую оно попало (`1:3` внутри `1:2` на nb — `zone: 2,
  slot: 2`), либо `zone: null`, если ни в какую. Братья, стол, подъём и фокус не трогаются; окно получает пометку
  `no-autoplace`. Ответ `{ok:true, placed, zone}`, `placed: 0` — «уже там»;
  свёрнутое, слишком узкое окно, чужая зона — `{ok:false, reason}`, сессия без
  окна — дословно `no window` (CLI даёт код 2). Отказы — только в журнал, без
  уведомления: просит агент, и ответ он читает сам. Ограничитель частоты общий
  с остальными `claude-place` — сразу за `window layout` перенос получит
  `throttled`. На маке режима нет (FancyZones — только Windows), и http-менеджера
  у mwm тоже нет: CLI откажет кодом 1 `no http manager for <host>`, не дойдя
  до запроса.
- **Режим `deck` (`childPlacement`, Стас 12.11).** Ребёнок занимает вторую
  основную зону монитора head целиком (та же зона, что у `stack`, а с явной
  `zone` — она), братья не двигаются, `slot` в трекере — 1. В раскладке группы
  все дети во второй зоне целиком (внуки через coord — тоже); поднимаются
  coord, head и выбранный ребёнок,
  остальных не поднимаем, чтобы не перетасовать колоду. Фокус — выбранному
  ребёнку. Режим раскладка берёт из своего конфига, контракт `claude-place`
  прежний.

## Заголовки релизов

Заголовок GitHub-релиза — `vX.Y.Z: <главная фича>`. Фича берётся из тела
релиза: тела здесь дописываются руками и начинаются с `## Раскладки окон для
терминалов Claude` — этот заголовок и едет в название. Пока тело осталось
автогенерацией — release-please (`## [4.1.0](…) (дата)`) или git-cliff (`## v4.2.0 - дата`,
его собирает `release.yml`), либо сразу рубрика вроде `### Bug Fixes`, — фичи в нём нет, и названием остаётся просто `vX.Y.Z`.

- `scripts/release-title.js` — вся логика; чистые `versionFromTag()`,
  `featureFromBody()`, `releaseTitle()` покрыты `scripts/release-title.test.js`.
- Вручную: `node scripts/release-title.js [--all] [--dry-run] [tag...]`
  (без аргументов — последний релиз). Нужен залогиненный `gh`.
- В CI: шаг `Set release title` в `release.yml` сразу после выпуска (событий от
  GITHUB_TOKEN GitHub в workflow не пускает, поэтому именно шаг) и
  `release-title.yml` на `release: edited` — правка тела переименовывает релиз.

## Getting started

1. Run `npm install` to install dependencies.
2. Copy `config.example.yaml` to `config.yaml` and adjust the window rules and paths.
3. Use `node src <command>` or `npm start -- <command>`.
4. Look into the `examples` directory for additional usage samples.

Run `npm test` to execute the vitest test suite. Tests cover pure helper functions extracted from placement, windows, store, fancyzones, monitors, geometry, window-match, scale, and stats modules. Functionality heavily depends on a Windows 11 environment with FancyZones enabled, so many scripts will not work on other platforms.

## Next steps

- Study the modules in `src/lib/` -- all main features are implemented there.
- Explore `config.example.yaml` to learn how rules are defined and how FancyZones monitors are referenced.
- Review `examples/*.js` for practical code snippets.
