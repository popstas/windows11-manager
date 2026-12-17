# claude-wt: Codex-сессии

Часть правил claude-wt, общее — `src/claude-wt/AGENTS.md`.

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

«Открыть в Antigravity» пикера — зеркало, команда `claude-agy-new` (http
`/claude-wt/agy-new`, MQTT `<base>/claude-agy-new`), тело то же `{cwd, cursor?,
noAutoplace?}`. Окно открывает `openAgyInDir` (`project.js`, общий `openInDir`
с `openCodexInDir`) шаблоном `agyLaunch` (`project-helpers.js`): свой
`claudeWt.launchAgy` главнее, иначе из `launch` — `ccfzf --session {id}` →
`ccfzf --agy-new '{cwd}'`. Проверка `cwd` (`codexCwdProblem`) и сторож
повтора (ключ `agy-new:<cwd>`, `pending`) те же; обёртки переподключения
нет. Сессии `agy` в дампе несут `vendor: "agy"` (`VENDORS` в
`sessions-helpers.js`), на плате openHASP имеют метку `ag:` (`VENDOR_LABEL` в
`ha/entities.js`), поддерживают `windowIcons.vendorBadges.agy`, а их хук
(`agy-progress.py` / `agy-title.py`) пишет стандартный `<id>.state.json`
(`source: "agy"`), который в `withVendorAgents` главнее дампа.

## Звонок на служебном письме Codex

`POST /claude-wt/bell-mail` регистрирует попытку доставки на UUID получателя.
`prepare` оставляет звук включённым. После начала хода хук подтверждает ту же
попытку и хеш промпта через `activate`. Пока отметка активна, WezTerm глушит
все звонки этой сессии, включая звонки о вопросах и запросах разрешения.
Список находится в `%USERPROFILE%/.wezterm-bell-mail`. Для совпадения нужны
однозначная привязка UUID к PID и заголовку, одно GUI-окно WezTerm с одной
вкладкой и одной панелью, а также звонок именно этой панели. Неизвестная
привязка, тёзки и несколько окон, вкладок или панелей оставляют звук
включённым.

Человеческий ввод очищает отметку и всю очередь уже подготовленных попыток,
поэтому письмо, поставленное в очередь во время человеческого хода, может
прозвучать и в своём следующем ходе. При смене UUID `retire` очищает
предыдущий UUID и отклоняет его запоздавшие попытки до перезапуска службы.
При отказе подготовки или недоступности менеджера письмо доставляется
обычным путём, без подтверждённого приглушения. Интеграция не добавляет
повторов доставки. Шина по-прежнему может повторить отправку, если результат
`codex queue` неизвестен после таймаута.

Если снятие отметки не дошло до менеджера или список не удалось удалить,
WezTerm может продолжить приглушение до срока строки, максимум 300 секунд
после её последней активации. Точный повтор активации оставляет срок прежним.
