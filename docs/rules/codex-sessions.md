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
ключа нет. В HA атрибут `vendor` — `claude`, `codex`, `agy` или id неизвестного
агента, у пустого слота пусто.
На плате перед заголовком codex стоит метка `cx:` (`haPrefix` в таблице
агентов `vendors.js`): `> cx:bus-smoke-codex`.

Всё, чем агенты различаются, — поля записи в `src/claude-wt/vendors.js`; веток
по имени агента в остальном коде нет (`vendors-sentinel.test.js`). Неизвестный
`vendor` (ccfzf новее менеджера) — не Claude: карточка из дампа есть, ответы и
печать с доски и из пикера отказывают «агент <id> не поддерживается».
Codex-ребёнок head опознаётся по дампу: строка `vendor: "codex"` с `headId`
(`codexChildIds`, `claudeWtCodexChildIds`). Файл в каталоге `children` назван
spawn-id, а окно codex привязано к `agentId`, поэтому по именам файлов его не
найти. Эти id дополняют каталог в `child-ids.js` (доска `hideChildren`, кнопки
панели задач) и в `bell-children.js` (звонок детей); набор детей Claude прежний.
«Открыть в codex» пикера — своя команда `claude-codex-new` (http
`/claude-wt/codex-new`, MQTT `<base>/claude-codex-new`), тело `{cwd, cursor?,
noAutoplace?}`; тело и поведение `claude-session-open` не менялись. Команда и
маршрут выводятся из `openNew` записи агента (`vendors.js`). Окно открывает
`openAgentInDir('codex')` (`project.js`) шаблоном `agentLaunch`: свой
`claudeWt.launchCodex`, иначе `launch` с `ccfzf --session {id}` →
`ccfzf --codex-new '{cwd}'`. `cwd` — абсолютный путь ssh-стороны, без `;` и
управляющих символов (`codexCwdProblem`). Повтор той же просьбы в 10 с —
`pending`. Обёртки переподключения у такого окна нет: id нового codex менеджер
не знает.

«Открыть в Antigravity» пикера — зеркало, команда `claude-agy-new` (http
`/claude-wt/agy-new`, MQTT `<base>/claude-agy-new`), тело то же `{cwd, cursor?,
noAutoplace?}`. Окно открывает `openAgentInDir('agy')` (`project.js`) тем же
`agentLaunch` (`project-helpers.js`): свой
`claudeWt.launchAgy` главнее, иначе из `launch` — `ccfzf --session {id}` →
`ccfzf --agy-new '{cwd}'`. Проверка `cwd` (`codexCwdProblem`) и сторож
повтора (ключ `agy-new:<cwd>`, `pending`) те же; обёртки переподключения
нет. Сессии `agy` в дампе несут `vendor: "agy"`, на плате openHASP имеют метку
`ag:` (`haPrefix` записи), поддерживают `windowIcons.vendorBadges.agy`, а их хук
(`agy-progress.py` / `agy-title.py`) пишет стандартный `<id>.state.json`
(`source: "agy"`), который в `withVendorAgents` главнее дампа.
