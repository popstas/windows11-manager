# src/claude-wt

Окна сессий Claude Code и Codex: запоминает и возвращает их место, раскладывает head и детей по зонам, отдаёт состояние в Home Assistant, на доску StreamDock и в дашборд. Работает внутри демона `node src/index.js claude-wt watch` и службы `node src/index.js mqtt`.

- Тесты: `npx vitest run src/claude-wt` (все — `npm test`).
- Публичный API: `index.js` (`startClaudeWt`, `stopClaudeWt`, `claudeWtStatus`, `getClaudeWtConfig`), `restore.js`, `inbox.js`.
- Подпапки со своими правилами: `dock/AGENTS.md`, `dashboard/AGENTS.md`.

| Задача касается | Прочитай |
|---|---|
| кнопок ответов на доске, `/claude-wt/session-answers` | `docs/rules/dock-answers.md` |
| Codex-сессий в шине | `docs/rules/codex-sessions.md` |
| агентов claude/codex/agy, нового агента | `src/claude-wt/vendors.js` (шапка) |
| входящих (Telegram, почта), `claudeWt.inboxes` | `docs/rules/inbox.md` |
| мёртвого окна (`lost`), `session-open` с `reopen: true`, `/claude-wt/close-window`, завершения окна WezTerm | `docs/rules/reopen.md` |
| озвучки, `POST /claude-wt/say` | `docs/rules/say.md` |
| карточек-уведомлений, `/claude-wt/notify-card` | `docs/rules/notify-card.md` |
| входа на сайт, `/claude-wt/login` | `docs/rules/login-requests.md` |
| местных сессий, `claudeWt.features.localSource` | `docs/rules/local-sessions.md` |
| частоты опроса, нагрузки цикла, `getWindows()` | `docs/rules/polling-budget.md` |
| раскладок `claude-place` | `docs/rules/claude-place.md` |
| окон head и детей по зонам | `docs/rules/head-zones.md` |

## claude-wt: связка четырёх мест

Список сессий собирается не только здесь. Хуки агента живут на pc-virt (`V:`),
пикер — в отдельном проекте `ccfzf-picker`, MQTT-клиент и экспорт в Home
Assistant переехали сюда же (`src/mqtt/`, `src/claude-wt/ha/`) и работают своим
процессом, `node src/index.js mqtt`, который поднимает трей; конфиг панели
openHASP — на shome (`R:`). Состояние течёт в одну сторону, нажатия — в
обратную, и каждая граница между частями уже приносила по багу.

Карта, потоки и измеренные ограничения: скилл `claude-wt`
(`~/.claude/skills/claude-wt/`). В скилле — только то, что касается
нескольких частей связки; правила самого менеджера живут здесь и в `docs/rules/`,
и новые пишутся сюда же.
Скилл читать перед правками в `src/claude-wt/`, в `ccfzf-picker` или в конфиге панели —
там же собраны грабли, которые невозможно вывести из кода одного репозитория
(вранье `mtime` по SMB, обрезка шаблонов в Home Assistant, отсутствие отступов у
кнопок openHASP).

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

**`snoozed` — отложенные сессии в файле трекера**, на верхнем уровне:
`{ "<sessionId>": untilSec }`, ключа нет, когда пусто. Читает ccfzf (подсказки
агенту не считают отложенные): snooze пикера приходит службе MQTT вместе с
`cache-warn`, и на другой машине его не видно. Служба держит наборы пикеров в
`data/snooze-wakes.json`, демон читает файл (`snooze-wakes.js`: один `statSync`
на тик, разбор при новом mtime), берёт по каждому id больший срок и только
будущий. Id и срок входят в `windowsFingerprint`, в `signalPrint` — нет. Здесь
только корни, которые отложил человек: потомков отложенного head читатель
разворачивает сам.

**`unreadAt` — вторая отметка в слоте, и она едет в файл трекера** (решение
Стаса 22.11). Одного отката `focusedAt` пикеру мало: у него своя отметка взгляда
(`seen.json`), складывается она с `focusedAt` по максимуму, и сессия, которую
пикер сам отметил просмотренной, после отката оставалась просмотренной — агент
вернуть её в непросмотренное не мог. Поэтому `claude-session-unread` кроме
отката `focusedAt` (по нему гаснут HA, панель задач и пикер прежней версии)
ставит `unreadAt` «сейчас» — epoch-секунды, как `focusedAt`, — а пикер считает
сессию непросмотренной, пока `unreadAt` новее и своей отметки, и `focusedAt`.
Новый фокус окна снимает её сам (`focusedAt` > `unreadAt`). У открытого окна без
слота (свёрнуто с рождения) обе отметки лежат в `state.marks` и переезжают в
слот, когда он заводится; чистятся только по возрасту (7 дней). Обратный ход —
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
(`reconnectWrapper`): `data/bin/ssh-reconnect.exe` — крейт `ssh-reconnect/`,
ради ~48 МБ commit на окно вместо node (решение Стаса 25.12), — а когда exe
нет, `src/claude-wt/ssh-reconnect.js` тем же `process.execPath`. Правила у них
продублированы, менять вместе; запускается копия из `data/bin/`, а не
`target/release/`, чтобы открытые окна не держали файл сборки. ssh вышел с
255 / -1 (снаружи 4294967295) — окно пишет «Соединение потеряно. Enter —
переподключиться»; Enter — команда повтора, любая другая клавиша — выход с 0,
и панель закрывается. Код 0 закрывает как раньше; 129 / 130 / 143 (сессию
закрыли сигналом, `claude-wt session close` шлёт SIGTERM) обёртка превращает в 0,
как и `claude-wt-new`; прочие коды выходят насквозь — WezTerm держит панель с
ошибкой. Повтор — всегда шаблон `launch`
(`ccfzf --session {id} --kiosk`) с id этой сессии: исходная команда
`claude -n` завела бы пустую тёзку, а `launchSession` снова отдал бы первый
промпт. Отсюда условие: обёртка ставится, только когда id известен и шаблон
передаёт его удалённой стороне (`{id}` / `{sessionId}`, у входящих со `skill` —
внутри `{specB64}`). `launchNew` для этого
получает придуманный менеджером uuid в `{sessionId}` (`claude -n … --session-id`),
`launchInboxSpec` — в поле `sessionId` spec; `launchInbox` (inbox со `script`) id
не передаёт и остаётся без переподключения. Повтор, упавший
быстрее 15 с (обрыв до первого запроса — транскрипта нет, `ccfzf` ответил
«not found»), предлагает исходную команду. Повтор едет обёртке одним
аргументом base64(JSON argv), правила — `nextStep()` в `reconnect-helpers.js` и
`next_step()` в `ssh-reconnect/src/main.rs`.
Пикеру (`publishedTerminal`) обёртка не отдаётся: его местные запуски — откат.


### Имя по задаче: поля `nameText` и `nameHead` у `terminal-prompt`

Шлёт tasks-mover («Сделать задачу» в Obsidian): `nameText` - строка задачи без
префикса `/do-task`, хвоста режима, чекбокса и дат, `nameHead` - режим с
`/head-session`. Без `name` менеджер зовёт `ccfzf --session-name [head]` по ssh
(`session-title.js`): хост и опции - из `claudeWt.launchNew`, без `-t`, с
`BatchMode=yes`, текст только через stdin. Занятое среди живых имя получает
`-2`, `-3`. Дольше 3 с, отказ ssh, пустой ответ - сессия открывается как без
полей (имя каталога), в журнале `session name: <причина>`, уведомления нет.
Менеджер прежней версии поля молча выбросит - выкатывать менеджер первым.

### Задача новому codex и agy: действие `terminal-agent-prompt`

`{action:'terminal-agent-prompt', cwd, name|nameText+nameHead, prompt, agent}` -
задача из окна ask не для Claude. `terminal-prompt` этим не менялся. Правила - в
`docs/rules/codex-sessions.md`.

### Модель новой сессии: поле `model` у `terminal-new` и `terminal-prompt`

Тело `claude-session-open` `{action:'terminal-new', cwd, name, model?}` или
`{action:'terminal-prompt', cwd, name, prompt, model?, effort?}`. Шлёт пикер модель
`projectHotkeyShiftModel` (Shift + проектная клавиша, Ctrl+Enter в окне ask),
без модели ключа в теле нет. Образец `^[A-Za-z0-9][A-Za-z0-9._-]*$` (`modelFromRequest`), тот же в пикере:
http на 9722 без авторизации, а модель попадает в командную строку шелла, поэтому
не прошедшее образец (`sonnet; rm`, `$(x)`, `a'b`, `sonnet[1m]`) - отказ 400 и
окна нет, не экранирование. Команда выводится из живого `launchNew`
(`modelLaunch`): `--model <m>` встаёт внутрь `$SHELL -ic '… claude …'`, как хвост
у `promptLaunch`, конфиг менять не нужно. Нет такого скрипта - отказ вслух, а не
сессия на модели по умолчанию. С промптом `--model <m>` встаёт перед его хвостом
(`promptLaunch(cfg, model)`); свой `claudeWt.launchPrompt` модель не несёт - с ним
и моделью отказ. Менеджер прежней версии поле молча выбросит - выкатывать менеджер
первым.

`effort` (только `terminal-prompt`, `terminal-new` его не берёт) - `low`,
`medium`, `high`, `xhigh`, `max` (`effortFromRequest`). Список закрытый по той же
причине, что образец модели: другое значение - отказ 400. Флаг `--effort <e>`
встаёт после `--model` той же `modelLaunch`, с моделью или без неё; правила
отказа общие с моделью. Менеджер прежней версии поле тоже молча выбросит.
