# Таблица агентов (claude / codex / agy)

Дата: 2026-12-19. Статус: на согласовании.

## Зачем

Менеджер знает три агента в окнах сессий: Claude Code, Codex и Antigravity
(`agy`). Знание о каждом размазано по ~15 местам в `src/claude-wt/` и
`src/commands/` в виде веток `vendor === 'agy' ? … : …`. Со временем новые
функции делаются не для всех агентов, и места расходятся — это уже давало
ошибки. Возможно, скоро добавится четвёртый агент: сейчас для него пришлось бы
править около 12 файлов и легко пропустить одно место.

Цель — одно место, где описан агент, и тест, который не даёт забыть агента в
новой функции.

## Цели, не-цели, анти-цели

Цели:
- модуль `src/claude-wt/vendors.js`: по записи на `claude`, `codex`, `agy` и
  явная запись для неизвестного вендора;
- все места, где сейчас ветвление по вендору, читают запись, а не сравнивают
  строки;
- контракт-тест: у каждой записи заполнено каждое поле; «не поддерживает» —
  явное `null`/`false`, а не пропущенный ключ;
- новый агент = одна запись + его разборщик экрана.

Не-цели:
- менять провод ccfzf ↔ менеджер (значения `vendor`, топики, маршруты, тело);
- сливать два конвейера ответов (`dock/answers.js` и `dock/session-answers.js`)
  — это отдельная задача;
- менять поведение для claude/codex/agy (кроме неизвестного вендора, см. ниже).

Анти-цели (провал, даже если работает):
- таблица, рядом с которой остались прямые `vendor === 'codex'` в логике
  ответов: через месяц снова два источника правды;
- запись с «умолчаниями», из-за которых новый агент молча наследует поведение
  Claude или Codex;
- слитые в одно правило настоящие различия codex и agy (проверка хода,
  `idle:`-ключ у agy).

## Ограничения

- Провод согласован с сессией `refactor-agent-vendor-table` (ccfzf-picker,
  делает зеркальную таблицу `frontend-src/agents.js`):
  - ключ записи = значение `vendor` из `ccfzf --state`: `'codex'`, `'agy'`;
    у Claude поле пустое (`''`) или его нет — внутри это `claude`, на проводе
    `'claude'` не ожидается;
  - маршрут и топик открытия нового агента выводятся из id: http
    `/claude-wt/<id>-new` → команда `claude-<id>-new`, тело
    `{cwd, cursor?, noAutoplace?}`; отклонение от образца — сначала написать
    той сессии;
  - неизвестный vendor (ccfzf новее менеджера) — не Claude и не Codex.
- Порядок выкатки независим от ccfzf-picker: провод не меняется.
- CI: `eslint src/`, `vitest run`. Тесты-помощники не должны грузить
  `node-window-manager` (правило `*-helpers.js`) — `vendors.js` чистый модуль
  без I/O; разборщики экрана импортируются из `wezterm-screen.js`, если тот не
  тянет I/O, иначе запись держит имя разборщика, а отображение имя → функция
  живёт в `wezterm-screen.js` (решение строителя, см. ниже).

## Подходы

Рассматривались три:

- **a) Таблица агентов с обязательными полями** — выбран Стасом. Все различия
  — поля записи, контракт-тест ловит забытого агента. ~12 файлов.
- b) Только убрать копии (пары `*-new`, `open*InDir`, общий `TURN_SOURCES`,
  `guardTurnId`, подпись). Меньше и безопаснее, но не мешает снова сделать
  функцию для одного агента — главная причина задачи не закрыта.
- c) Таблица только для простых сведений (подпись, источник хода, префикс,
  запуск), логика ответов остаётся ветками. Расходятся как раз ветки —
  главная причина остаётся.

## Запись агента

```js
{
  id: 'codex',                 // = vendor на проводе; у claude — 'claude' внутри, '' на проводе
  name: 'Codex',               // для людей: 'Claude' | 'Codex' | 'Antigravity' (как в ccfzf-picker);
                               // тексты отказов про agy станут «Antigravity» вместо «agy» — моё решение,
                               // тест dock/session-answers.test.js:320 правится
  haPrefix: 'cx:',             // префикс строки на панели HA; claude — null
  turnSource: 'codex-choices', // progress.source хода с вопросами; claude — null
  strict: true,                // точное поле ввода: sameInput без пробелов-допусков,
                               // reply-guard, проверка панели/pid, marks на экране
  inputBox: codexInputBox,     // разборщик поля ввода WezTerm или null
  validTurn: (p) => …,         // правило согласованности хода (см. ниже)
  guardTurnId: (ask) => …,     // ключ reply-guard; claude — null
  dialog: false,               // диалог разрешения отвечается с доски
  openNew: { launchKey: 'launchCodex', ccfzfFlag: '--codex-new' }, // claude — null
  dumpMerge: 'rollout',        // как состояние из дампа ccfzf сливается с хуком; см. ниже
}
```

Записи (значения = сегодняшнее поведение):

| поле | claude | codex | agy | unknown |
|---|---|---|---|---|
| name | Claude | Codex | Antigravity | id как есть |
| haPrefix | null | `cx:` | `ag:` | null |
| turnSource | null | `codex-choices` | `agy` | null |
| strict | false | true | true | true |
| inputBox | claudeInputBox | codexInputBox | agyInputBox | null |
| validTurn | всегда true | turnId обязателен, `choices.id === turnId` | turnId обязателен только при choices | всегда true (данных хода нет; запрет ввода — через `inputBox: null`) |
| guardTurnId | null | `ask.turnId` | `turnId \|\| idle:<turnAt>` | null |
| dialog | true | false | false | false |
| openNew | null | launchCodex / `--codex-new` | launchAgy / `--agy-new` | null |
| dumpMerge | `context` (только контекст из `agent`) | `rollout` | `state` (как сейчас indexVendors) | `state` (карточка из дампа остаётся) |

`unknown` строится функцией `vendorOf(raw)`: `''`/`undefined` → claude,
известный id → его запись, иначе — копия `unknown` с `id = raw` (для журнала).
`inputBox: null` значит «поля нет» → ответы и ввод с доски для такой сессии
невозможны, отказ с текстом «агент <id> не поддерживается». `canAnswer` не
меняется: у unknown нет файла хука, значит нет и `choices`. Кадр доски
(summary, codeBlock, команды) у unknown-сессии остаётся — `validTurn` не
роняет его (`view.js:261`). Моё решение после проверки.

Неизвестный vendor попадает в индекс `vendors` (`indexVendors`) с `vendor: <id>`:
так он не считается Claude. Следствия принимаются как нужные: `codexChildIds`
делает его ребёнком head (ccfzf знает голов любого агента), `vendor` уходит в
строки дашборда, доски, меню и HA (`ha/session-slots.js`) без префикса.
Моё решение после проверки.

`inputBox` в записи — одна сигнатура для всех: `(screen) => {text, visibleText,
output} | null`; claude оборачивает `claudeInputBox` (`output` = `plainScreen`),
чтобы `hasMark` не ветвился.

### Проверка хода

Сегодня `validVendorTurn` отвергает несовпадение пары vendor/source в обе
стороны: и `vendor: 'codex'` с `source: 'agy'`, и строгий vendor без своего
source (`{vendor: 'agy', source: undefined}` → `false`, тест
`progress-helpers.test.js:519`). В новом виде:

1. `rec = vendorOf(progress.vendor)`; `srcRec` — запись, у которой
   `turnSource === progress.source` (или нет такой);
2. `srcRec` есть и `srcRec !== rec` → `false`;
3. `rec.turnSource` не `null` и `progress.source !== rec.turnSource` → `false`
   (строгий vendor без своего source);
4. иначе — `rec.validTurn(progress)`.

Поведение для claude/codex/agy совпадает с текущим; тест `:519` остаётся.

## Что переводится на таблицу

| место | сейчас | станет |
|---|---|---|
| `commands/claude-commands.js:644,675` | две копии `claude-codex-new` / `claude-agy-new` | одна фабрика `openNewCommand(record)`, команды по записям с `openNew` |
| `http-server.js:36-37`, `commands/build.js:175-177` | ручные строки маршрутов и команд | вывод из записей: `/claude-wt/<id>-new` → `claude-<id>-new` |
| `project.js:385,397` `openCodexInDir`/`openAgyInDir` | две обёртки над `openInDir` | `openAgentInDir(id, opts)`; старые имена — если на них есть внешние вызовы (winMan, dock/menu-open) |
| `project-helpers.js:526,539` `codexLaunch`/`agyLaunch` | две функции | `agentLaunch(cfg, record)` из `openNew` |
| `progress-helpers.js:88-115` `TURN_SOURCES`, `isStrictVendor`, `validCodexTurn`, `validVendorTurn` | списки и ветки | из таблицы (см. «Проверка хода») |
| `asked.js:89` второй `TURN_SOURCES` | копия | из таблицы |
| `view.js:277`, `dock/session-answers.js:272` | инлайн `source === 'codex-choices' \|\| source === 'agy'` | «source — источник хода» из таблицы |
| `dock/answers.js:334`, `dock/session-answers.js:266` `guardTurnId` | две копии | `record.guardTurnId` |
| 5× `vendor === 'agy' ? 'agy' : 'Codex'` | подпись в отказах | `record.name` |
| `dock/answers.js:829`, `dock/session-answers.js:276` | отказ диалога по двум строкам | `!record.dialog` → «диалог <name> не поддерживается» |
| `sessions-helpers.js:305` `VENDORS`, `:345` `s.vendor` | свой список | `vendorOf` + `dumpMerge` |
| `ha/entities.js:43` `VENDOR_LABEL` | своя таблица | `record.haPrefix` |
| `wezterm-screen.js` `inputBoxState`, `sameInput`, `hasMark` | ветки по vendor | `record.inputBox`, `record.strict` |
| `progress-helpers.js:273` слияние с rollout | `vendor === 'codex'` | `record.dumpMerge === 'rollout'`; сам алгоритм не меняется |
| `dock/menu.js:103`, `dock/menu-open.js:58` пункт `codex` | только codex | клавиша `agent` вместо `codex`; нажатие открывает второй уровень меню: по пункту на каждую запись с `openNew` (сейчас codex и agy), кроме агента самой сессии; пункт открывает `openAgentInDir(id)` (решение Стаса 2026-12-19) |
| `found.vendor ?? 'claude'` (answers, session-answers) | разбросано | `vendorOf(found.vendor).id` |

## Контракт-тест

`src/claude-wt/vendors.test.js`:
- у каждой записи (включая `unknown`) есть каждый ключ из списка полей;
  значение `undefined` — ошибка, `null`/`false` — допустимо;
- `turnSource` уникальны; `haPrefix` уникальны;
- для записей с `openNew` в `buildCommandMap` есть `claude-<id>-new`, в
  маршрутах http — `/claude-wt/<id>-new`;
- `vendorOf('')`, `vendorOf(undefined)` → claude; `vendorOf('zzz')` →
  unknown с `id: 'zzz'`.

Плюс тест-сторож: в `src/` (кроме `vendors.js`, тестов и фикстур) нет
сравнений с литералами `'codex'`/`'agy'`/`'codex-choices'` (grep в тесте).
Он и держит анти-цель «два источника правды».

## Поведение, которое меняется

1. Меню «ещё…» доски получает пункт agy рядом с codex (решение Стаса 2026-12-19).
   Ряд ответов — 5 клавиш (`KEYS`), меню уже занимает все 5, поэтому клавиша
   `codex` становится клавишей `agent` со вторым уровнем: codex, agy и любой
   будущий агент с `openNew`, кроме агента сессии. Второй уровень открывается
   всегда, даже с одним пунктом — моё решение: предсказуемое нажатие.
   Таймаут и выход из второго уровня — как у меню «ещё…» (`timeoutMs`).
2. Неизвестный vendor: сейчас `indexVendors` отбрасывает строку и сессия
молча считается Claude (ввод, ответы, диалог по правилам Claude). Станет:
запись `unknown`, без ввода и ответов с доски, без HA-префикса.
3. Подпись agy в отказах: «Antigravity» вместо «agy».

## Оставлено строителю

- где живёт отображение «запись → разборщик экрана», если `wezterm-screen.js`
  нельзя импортировать в чистый модуль;
- сохранять ли старые экспортные имена (`openCodexInDir`, `codexLaunch`,
  `isStrictVendor`) как тонкие обёртки — по наличию внешних вызовов (Tauri,
  ccfzf, примеры);
- как устроен второй уровень в состоянии меню (`answers.js:399`, `kind: 'items'`) — новым `kind` или вложенным списком;
- точное имя поля `dumpMerge`, если по коду ложатся лучше
  другие;
- порядок перевода мест — каждое отдельным коммитом, тесты зелёные после
  каждого.
