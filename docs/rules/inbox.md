# claude-wt: входящие (Telegram, почта)

Часть правил claude-wt, общее — `src/claude-wt/AGENTS.md`.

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
`[inbox:<name>]`. На вкладке Daemon окна настроек (блок claude-wt) полей inbox'ов нет, только пауза (`gapMs` и `background`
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

