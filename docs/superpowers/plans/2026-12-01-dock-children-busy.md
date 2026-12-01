# Работа потомков head на доске — план

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** карточка head в `idle` становится цвета морской волны, пока работает хоть один его потомок.

**Architecture:** ccfzf добавляет в дамп `headId`. Менеджер строит из него карту «сессия → родитель», от каждой работающей сессии поднимается по ней и отмечает предков. Доска меняет фон только у серой карточки с такой отметкой.

**Tech Stack:** ccfzf — bash и Python без зависимостей, тесты запускаются напрямую через `python3`. Менеджер — Node (ESM), vitest, eslint.

**Spec:** `docs/superpowers/specs/2026-12-01-dock-children-busy-design.md`

## Global Constraints

- `headId` — необязательное поле дампа. У сессии без родителя ключа нет.
- Поле пишут оба режима, `--state` и `--dump`.
- Менеджер не читает с сетевого диска ничего нового и не читает чаще.
- `slotStatus` и `buildSlots` не меняются. openHASP, Home Assistant, пикер, панель задач и звонок — тоже. Новых ключей конфига нет.
- Фон карточки — `#0b7a75`, строчными буквами.
- Собственные статусы head важнее. Карточка с меткой `?` и просмотренный вопрос остаются серыми.
- Оба репозитория публичные: настоящих имён сессий, клиентов и id в коде, тестах, коммитах и PR быть не должно.
- Мерж и выкатка — только после ока Стаса на готовый код.

## Рабочие копии

| Репозиторий | Worktree | Ветка |
|---|---|---|
| ccfzf | `~/projects/shell/ccfzf.dump-head-id` (создать от `origin/main`) | `feat/dump-head-id` |
| менеджер | `~/projects/js/windows11-manager.dock-children-busy` (уже есть) | `feat/dock-children-busy` |

В основном каталоге `~/projects/shell/ccfzf` до задачи 4 ничего не менять и веток не переключать: это живой агрегатор, и там открыта чужая сессия. Другие worktree ccfzf тоже чужие, их не трогать.

Для тестов менеджера в его worktree нужна ссылка: `ln -s ../windows11-manager/node_modules node_modules`. `.gitignore` её не закрывает: правило `node_modules/` действует на каталог, а не на ссылку. Поэтому `git add` — только с путями, без `-A` и `.`. Перед удалением worktree убрать саму ссылку командой `rm node_modules`, без `/` на конце.

## Review Focus

1. `--dump` после `--state`: хук SessionStart запускает его при каждом старте сессии, `headId` должен остаться (задача 1).
2. Интерактивный запуск ccfzf тоже пишет дамп, отдельным вызовом `py dump`, и не должен стирать `headId`. Новый ребёнок без транскрипта тоже получает поле (задача 1).
3. Каталога `children` нет, или он выключен пустой переменной: дамп пишется без `headId` и без ошибки (задача 1).
4. Цикл в записях, которые правили руками: обход заканчивается, доска строится (задача 2).
5. Дамп битый или без `headId`: дерево пустое, список сессий строится (задача 2).
6. Ребёнок скрыт с доски через `hideChildren` или `hideDimmed`: карточка head всё равно меняет цвет (задача 3).

---

### Task 1: `headId` в дампе ccfzf

**Files:**
- Modify: `ccfzf` — `DUMP_OPTIONAL` и комментарий над ним, режим `dump`, **оба** вызова `py dump`: для `--dump` и в `dump_state()` (интерактивный запуск)
- Modify: `docs/dumps.md`
- Test: `tests/test_children.py`, `tests/test_state_mode.py` (`run_dump`), `tests/test_dump_shape.py`, `tests/test_claude_wt_new.py`

**Interfaces:**
- Consumes: `read_children(path, sids) -> {id: {head?, headId?}}`, уже есть.
- Produces: необязательное строковое поле `headId` в записях `sessions[]` дампа.

- [ ] **Step 1: Тесты дампа в `tests/test_children.py`**

`run_dump`, `fresh_session` и `C` импортировать из `test_state_mode`. Вспомогательную `dump_rows(path)` написать, она возвращает `{id: запись}`.

```python
def test_both_dump_writers_carry_the_head_id():
    with tempfile.TemporaryDirectory() as tmp:
        build_home(tmp, [A, B])
        write_child(os.path.join(tmp, ".ccfzf", "children"), A, head="head-x", headId=HEAD_ID)
        path = os.path.join(tmp, "dump.json")
        run_state(tmp, path, env_extra={"CCFZF_STATE_DUMP_MAX_AGE": "0"})
        by_state = dump_rows(path)
        run_dump(tmp, path)
        by_dump = dump_rows(path)
        for rows in (by_state, by_dump):
            assert rows[A]["headId"] == HEAD_ID, rows[A]
            assert "head" not in rows[A], rows[A]
            assert "headId" not in rows[B], rows[B]


def test_dump_without_a_children_directory_has_no_head_id():
    with tempfile.TemporaryDirectory() as tmp:
        build_home(tmp, [A])
        path = os.path.join(tmp, "dump.json")
        run_dump(tmp, path)
        assert "headId" not in dump_rows(path)[A]
```

Третий тест, `test_dump_with_children_turned_off_has_no_head_id`: запись для `A` есть, `--dump` запускается с `CCFZF_CHILDREN_DIR=""`, код выхода 0, ключа `headId` нет. `run_dump` не принимает окружение, поэтому добавить ей параметр `env_extra=None`, как у `run_state`.

Новый ребёнок попадает в дамп без транскрипта, через `extra`. `fresh_session` запускает для такого случая подставной `claude`:

```python
def test_a_child_without_a_transcript_has_the_head_id_in_both_dumps():
    with tempfile.TemporaryDirectory() as tmp:
        build_home(tmp, [A])
        write_child(os.path.join(tmp, ".ccfzf", "children"), C, head="head-x", headId=HEAD_ID)
        path = os.path.join(tmp, "dump.json")
        with fresh_session(tmp):
            run_state(tmp, path, env_extra={"CCFZF_STATE_DUMP_MAX_AGE": "0"})
            by_state = dump_rows(path)
            run_dump(tmp, path)
            by_dump = dump_rows(path)
        for rows in (by_state, by_dump):
            assert rows[C]["headId"] == HEAD_ID, rows[C]
```

Тест `test_every_dump_call_passes_the_children_directory` читает текст `ccfzf`, склеивает строки, перенесённые через `\`, и берёт команды, которые начинаются с `py dump `. Их ровно две, и в каждой последний аргумент перед перенаправлением — `"$CHILDREN_DIR"`. Сквозные тесты запускают только `--dump` и `--state`, вызов из `dump_state()` они не проверяют.

В `tests/test_dump_shape.py` добавить тест `dump_record`: непустой `headId` попадает в запись, а при пустом или отсутствующем ключа нет.

- [ ] **Step 2: Тест порядка запуска в `tests/test_claude_wt_new.py`**

Подставной `claude` (`FAKE`) при запуске дополнительно пишет в JSON ключ `record`: есть ли в этот момент файл `$CCFZF_CHILDREN_DIR/<id после --session-id>.json`.

```python
def test_the_record_exists_before_claude_starts():
    e = Env()
    r = e.run(*e.good())
    assert r.returncode == 0, r.stderr
    assert e.called()["record"] is True
```

Код уже пишет запись до запуска, тест это закрепляет и должен пройти сразу.

- [ ] **Step 3: Запустить тесты**

Run: `python3 tests/test_children.py; python3 tests/test_claude_wt_new.py`
Expected: `test_both_dump_writers_carry_the_head_id` падает с `KeyError: 'headId'`, тест порядка запуска проходит. Каждый файл останавливается на первом упавшем тесте, поэтому тест без транскрипта, тест вызовов и тест `dump_record` запустить отдельно и убедиться, что до реализации они падают.

- [ ] **Step 4: Реализация**

- `DUMP_OPTIONAL = ("projectCwd", "worktree", "headId")`. В комментарии объяснить: по `headId` менеджер узнаёт, чьи потомки работают; поле стоит около 50 байт и есть только у дочерних сессий.
- В bash **оба** вызова `py dump` получают `"$CHILDREN_DIR"` последним аргументом, после `"$WINDOWS_DIR"`. Если пропустить вызов в `dump_state()`, каждый интерактивный запуск ccfzf будет стирать поле. В Python это `sys.argv[8]`, а если аргумента нет — пустая строка.
- В режиме `dump` один раз вызвать `read_children(children_dir, <id всех сессий дампа, включая extra>)`. В `dump_record` передать только `headId`.
- Режим `state` менять не нужно: `headId` уже есть в строке, и `dump_record` его подхватит.
- В `docs/dumps.md` добавить `headId` в абзац про `projectCwd` и `worktree`: откуда берётся, когда ключа нет, кто читает.

- [ ] **Step 5: Запустить тесты**

Run: `for t in tests/test_*.py; do python3 "$t" >/dev/null || echo "FAIL $t"; done; node --test tests/cli/*.test.mjs`
Expected: строк `FAIL` нет, у node `fail 0`. Если тест падает, проверить его на `origin/main`: падает и там — указать это в отчёте и не чинить.

- [ ] **Step 6: Проверить на настоящих данных, живой дамп не трогать**

```bash
T=$(mktemp -d)
export CCFZF_PROJECTS_FILE= CCFZF_FACTS_FILE=$T/facts.json CCFZF_WORKTREES_FILE=$T/worktrees.json
CCFZF_SESSIONS_FILE=$T/state.json CCFZF_STATE_DUMP_MAX_AGE=0 ./ccfzf --state >/dev/null
CCFZF_SESSIONS_FILE=$T/dump.json ./ccfzf --dump
for f in state dump; do jq -c '[.sessions[]|select(.headId)|{id,headId}]|sort_by(.id)' $T/$f.json; done
for i in 1 2 3; do ( time CCFZF_SESSIONS_FILE=$T/dump.json ./ccfzf --dump ) 2>&1 | grep real; done
```

Expected: списки непустые и одинаковые, если между запусками не открылась новая сессия. Для трёх записей сверить `headId` с `~/.ccfzf/children/<id>.json`. Время `--dump` сравнить с основным каталогом: те же переменные, временный `CCFZF_SESSIONS_FILE`. В отчёт взять только числа, без имён и id.

- [ ] **Step 7: Коммит**

```bash
git add ccfzf docs/dumps.md tests/test_children.py tests/test_claude_wt_new.py tests/test_dump_shape.py tests/test_state_mode.py
git commit -m "feat(dump): headId — чья это дочерняя сессия"
```

---

### Task 2: кто ждёт потомков

**Files:**
- Modify: `src/claude-wt/sessions-helpers.js`, `src/claude-wt/sessions.js`, `src/claude-wt/view-helpers.js`, `src/claude-wt/view.js`
- Test: `src/claude-wt/sessions-helpers.test.js`, `sessions.test.js`, `view-helpers.test.js`, `view-sessions.test.js`

**Interfaces:**
- Consumes: `headId` из задачи 1. Без поля всё работает как раньше.
- Produces:
  - `indexHeads(dump) -> { [id]: headId }` в `sessions-helpers.js`;
  - поле `heads` в результате `loadSessionSourcesFor`;
  - `ancestorsOf(ids, heads) -> Set<string>` в `view-helpers.js`, где `ids` — любой iterable с id;
  - параметр `heads = {}` у `buildSessionList` и поле строки `agentChildrenActive: boolean`.

- [ ] **Step 1: Тесты дерева**

```js
describe('indexHeads', () => {
  it('берёт только непустую строку, которая не равна id самой сессии', () => {
    expect(indexHeads({ sessions: [
      { id: 'kid', headId: 'head' }, { id: 'self', headId: 'self' },
      { id: 'empty', headId: '' }, { id: 'num', headId: 7 }, { id: 'none' }, { headId: 'head' }, null,
    ] })).toEqual({ kid: 'head' });
    expect(indexHeads(null)).toEqual({});
    expect(indexHeads({ sessions: 'x' })).toEqual({});
  });
});

describe('ancestorsOf', () => {
  it('поднимается на любую глубину, сама сессия в предки не попадает', () => {
    expect([...ancestorsOf(['exec'], { exec: 'coord', coord: 'head' })].sort()).toEqual(['coord', 'head']);
    expect(ancestorsOf(['head'], { exec: 'head' }).size).toBe(0);
    expect(ancestorsOf([], { exec: 'head' }).size).toBe(0);
  });
  it('цикл в записях обход не вешает', () => {
    expect([...ancestorsOf(['a'], { a: 'b', b: 'c', c: 'a' })].sort()).toEqual(['b', 'c']);
    expect([...ancestorsOf(['x'], { x: 'b', b: 'c', c: 'b' })].sort()).toEqual(['b', 'c']);
  });
});
```

В `sessions.test.js`:
- В тесте `loadSessionSourcesFor` дать первой сессии каждого дампа `headId: 'h-<id>'`. Число `stat` прежнее, в ожидаемом результате есть `heads: { r1: 'h-r1', l1: 'h-l1' }`.
- Новый тест: если дампа нет или в нём битый JSON, `loadSessionSourcesFor(...).heads` равен `{}`.

- [ ] **Step 2: Тесты активности в `view-helpers.test.js`**

Дерево: `heads = { exec: 'coord', coord: 'head' }`. У `head` и `coord` состояние `idle`, у `exec` — `active`. Записи прогонять через `normalizeProgress`. Проверять список id, у которых `agentChildrenActive === true`:

| Тест | Ожидание |
|---|---|
| все три окна открыты | `['coord', 'head']` |
| окно `coord` закрыто, слот остался | `['coord', 'head']` |
| слота `coord` нет | `['head']` |
| окно `exec` закрыто | `[]` |
| у `exec` поле `question: 'Какой вариант?'` | `[]` |
| `exec` в `question`, `review` или `idle` | `[]` |
| запись `exec` прошла через `settleStale` через 1801 с | `[]` |
| запись `exec` прошла через `settleStale` через 1800 с | `['coord', 'head']` |
| `exec` в `review`, его фоновый агент новее и `active` | `['coord', 'head']` |
| то же, но у фонового агента есть `question` | `[]` |
| `heads` не передан | `[]`, у каждой строки поле равно `false` |

- [ ] **Step 3: Тест связки в `view-sessions.test.js`**

Фикстура: в дампе `build` получает `headId: 'mid'`. Добавить сессию `mid` с `headId: 'ask'`, без слота и окна. Запись `build` — `state: 'active'`, `event: 'tool-done'`.

```js
it('работа внука доходит до head через сессию без слота', () => {
  const rows = claudeWtSessions({ openOnly: true }).sessions;
  expect(rows.filter((s) => s.agentChildrenActive).map((s) => s.id)).toEqual(['ask']);
});
```

Список файлов в тесте «обращений к файлам не больше прежнего» оставить как есть: он доказывает, что новых чтений нет.

- [ ] **Step 4: Запустить тесты**

Run: `npx vitest run src/claude-wt/sessions-helpers.test.js src/claude-wt/sessions.test.js src/claude-wt/view-helpers.test.js src/claude-wt/view-sessions.test.js`
Expected: новые тесты падают, потому что функций, поля `heads` и `agentChildrenActive` ещё нет. Строки таблицы с ожиданием `[]` (кроме последней) проходят сразу: они следят, чтобы правило не стало шире. Порог `settleStale` уже проверяет `progress-helpers.test.js`, а строки про 1800 и 1801 с проверяют, что дерево берёт состояние после него.

- [ ] **Step 5: Реализация**

- `indexHeads` устроить как `indexProjectOwners`. Значение `heads` хранить в кеше дампа рядом с `owners` во всех трёх местах: в `EMPTY`, при успешном чтении и в ветке с ошибкой.
- В `loadSessionSourcesFor` получить `heads` через `mergeField(all, 'heads')` из того же `all`. `claudeWtSessions` передаёт его в `buildSessionList`.
- `ancestorsOf` ведёт отдельный набор пройденных id для каждой стартовой сессии, в него входит и она сама. Повтор останавливает подъём.
- В `buildSessionList` сессия работает, если `openMap.has(id)`, а у `activeAgent(id, progress, agents).agent` состояние `active` и пустое `question`. Предков посчитать один раз до построения строк.

- [ ] **Step 6: Запустить тесты и lint**

Run: `npx vitest run src/claude-wt && npm run lint`
Expected: PASS, замечаний нет.

- [ ] **Step 7: Коммит**

```bash
git add src/claude-wt
git commit -m "feat(claude-wt): признак работающих потомков у сессии"
```

---

### Task 3: цвет карточки

**Files:**
- Modify: `src/claude-wt/dock/slots.js` (`markedSlots`), `src/claude-wt/dock/render.js` (`BG_CHILDREN`, `slotSvg`), `AGENTS.md` (раздел доски)
- Test: `src/claude-wt/dock/slots.test.js`, `src/claude-wt/dock/render.test.js`, `src/claude-wt/ha/export.test.js`

**Interfaces:**
- Consumes: `agentChildrenActive: boolean` у строки сессии (задача 2).
- Produces: `childrenActive: boolean` у слота доски. `slotSvg` учитывает его только при `status === 'idle'`.

- [ ] **Step 1: Тесты `render.test.js`**

```js
it('работающие потомки меняют только серый фон', () => {
  const bg = (over) => slotSvg(slot(over)).match(/<rect[^>]*fill="(#[0-9a-f]{6})"/)[1];
  expect(bg({ status: 'idle', childrenActive: true })).toBe('#0b7a75');
  expect(bg({ status: 'idle', childrenActive: false })).toBe('#3a3a3e');
  for (const status of ['active', 'question', 'review', 'closed', 'empty']) {
    expect(bg({ status, childrenActive: true }), status).toBe(bg({ status }));
  }
});
```

Второй тест: если заменить фон, SVG слота `idle` с `childrenActive: true` и без него совпадают.

- [ ] **Step 2: Тесты `slots.test.js`, блок `describe('работа потомков')`**

Список строить через `buildSessionList`, как в соседних блоках. `head` — в слотах, `kid` — `active`, `heads = { kid: 'head' }`. Проверять фон карточки `head`, найдя его слот по id в `dock.slots()`. В конфиге 3 слота.

| `head` | Фон |
|---|---|
| `idle`/`compact` | `#0b7a75` |
| `review`, просмотрен | `#0b7a75` |
| `idle`/`attention`, тихий ход, итог для человека просмотрен | `#0b7a75` |
| `review`, не просмотрен | `#b06a35` |
| `idle`/`attention`, не просмотрен и не тихий | `#b06a35` |
| `question`, не просмотрен | `#7e6d1c` |
| `question`, просмотрен | `#3a3a3e` |
| `review`, просмотрен, есть `choices` (метка `?`) | `#3a3a3e` |
| `active` | `#2e7d32` |

Ещё три теста:
- `kid` скрыт через `childIds: () => new Set(['kid'])`, а затем отдельно через `dimmedIds`: его нет среди слотов, карточка `head` `#0b7a75`.
- `kid` скрыт через `childIds`, перешёл в `review`, и интервал снимка прошёл: SVG карточки `head` другой, фон снова `#3a3a3e`, версия `frame()` изменилась. Если `kid` останется на доске, версия изменится из-за его собственной карточки, и тест ничего не докажет.
- Кадр по-прежнему отдаёт наружу только `slot` и `svg`.

- [ ] **Step 3: Тест `ha/export.test.js`**

В тесте «признаки меток доски на сообщения и отпечаток имён не влияют» добавить к признакам `agentChildrenActive: true`. Тест должен пройти сразу: он следит, чтобы признак не попал в openHASP и Home Assistant.

- [ ] **Step 4: Запустить тесты**

Run: `npx vitest run src/claude-wt/dock src/claude-wt/ha`
Expected: тесты с фоном `#0b7a75` падают, там пока `#3a3a3e`. Тест `export.test.js` проходит.

- [ ] **Step 5: Реализация**

- В `render.js` добавить отдельную константу `BG_CHILDREN = '#0b7a75'`, не ключ в `BG`: `slotSvg` определяет по ключам `BG`, какие статусы существуют. Фон — `BG_CHILDREN`, если `status === 'idle'` и `slot.childrenActive === true`, иначе `BG[status]`. Слот со `status: 'children'` по-прежнему рисуется как `empty`, добавить такой тест в `render.test.js`.
- В `markedSlots` признак `childrenActive` равен `true`, если статус слота `idle`, `s.agentState !== 'question'`, `s.agentAsks !== true` и `s.agentChildrenActive === true`.
- В `AGENTS.md` в абзац о метках доски добавить: когда карточка становится `#0b7a75`, что важнее этого цвета, откуда берётся дерево (`headId` в дампе ccfzf), правило «потомок работает» и его связь с `active_descendant` в хуке ccfzf, ограничения из спеки.
- В комментарии к `BG_CHILDREN` написать, что этот цвет — исключение: он говорит о потомках, а не о самой сессии.

- [ ] **Step 6: Запустить все тесты и lint**

Run: `npm test && npm run lint && git diff --check origin/master`
Expected: всё проходит, замечаний нет.

- [ ] **Step 7: Коммит**

```bash
git add src/claude-wt/dock src/claude-wt/ha/export.test.js AGENTS.md
git commit -m "feat(dock): цвет карточки head, пока работают потомки"
```

После задачи 3 запушить обе ветки и открыть PR в обоих репозиториях. Дождаться CI, если он есть, и проверить весь дифф. **Дальше — только после ока Стаса.**

---

### Task 4: выкатка и проверка на nb

Выполнять только после ока Стаса на готовый код. Порядок для ccfzf — решение Стаса 01.12 («4a»), исключение только для этой правки. Для менеджера порядок обычный: сначала выкатка ветки, потом мерж.

- [ ] **Step 1: ccfzf, перед мержем**

Повторить задачу 1, шаг 6 на последнем коммите ветки. Head предупреждает сессию, которая ведёт работу в основном каталоге ccfzf, что там будет `git pull --ff-only`. В основном каталоге проверить `git status`: ветка `main`, изменённых отслеживаемых файлов нет. Неотслеживаемые файлы не трогать. Если что-то не так — остановиться и написать head.

- [ ] **Step 2: ccfzf, мерж и обновление**

Смержить PR, затем в `~/projects/shell/ccfzf` выполнить `git pull --ff-only`. Запустить `~/bin/ccfzf --dump`.

Run: `jq '[.sessions[]|select(.headId)]|length' ~/.ccfzf.sessions.json`
Expected: больше 0. Через 2 минуты, после обновлений от пикера, по-прежнему больше 0. `~/bin/ccfzf --state | jq '.sessions|length'` тоже возвращает число больше 0.

Если что-то сломалось, сразу написать head. Откат — revert-PR и снова `git pull --ff-only`, ветку в основном каталоге не переключать.

- [ ] **Step 3: менеджер, выкатка ветки**

Run из worktree менеджера: `BRANCH=feat/dock-children-busy ../windows11-manager/data/scripts/deploy-pc.sh --no-build`

Скрипт проверен по коду: от текущего каталога он не зависит, с pc-virt ничего не копирует. На nb он делает `git fetch`, `git checkout $BRANCH` и `git pull --ff-only`, копирует `wezterm\wezterm.lua` из репозитория поверх `%USERPROFILE%\.wezterm.lua` и перезапускает трей. Поэтому ветка должна быть запушена.

Перед запуском проверить три условия. Если хоть одно не выполнено — остановиться и написать head:
- ветка содержит свежий `origin/master`: `git fetch && git merge-base --is-ancestor origin/master HEAD`. Иначе выкатка вернёт на nb старый код вместо чужих изменений;
- на nb репозиторий на `master`, изменённых отслеживаемых файлов нет. Другая ветка значит, что идёт чужая выкатка;
- `%USERPROFILE%\.wezterm.lua` на nb совпадает с `wezterm\wezterm.lua` в репозитории nb. Иначе скрипт сотрёт ручную правку.

Expected: на nb в `C:\projects\js\windows11-manager` стоит последний коммит ветки. Трей, `index.js mqtt` и `index.js claude-wt` работают по одному в session 1, время старта новое.

- [ ] **Step 4: проверка на nb**

- `GET http://nb.popstas.pro:9722/claude-wt/slots` возвращает 200. `/claude-wt/answers` с pc-virt возвращает 403.
- Head в `idle` без `?`, его внук работает: фон `#0b7a75`. Сверить состояния с `~/.claude/claude-wt/<id>.state.json`. Подойдёт любое дерево head → coord → исполнитель. Ради проверки чужие сессии не трогать.
- Внук закончил, других работающих потомков нет, head всё ещё в `idle`: через несколько секунд фон `#3a3a3e`.
- Head работает: фон `#2e7d32`.
- В логе после перезапуска нет новых WARN и ERROR. Число строк «снимок слотов строился» за 15 минут сравнить с предыдущими 15 минутами. Если их заметно больше, до мержа написать head.
- Случаи, которых не было вживую, перечислить в отчёте как непроверенные.

- [ ] **Step 5: вид и мерж менеджера**

Head просит Стаса посмотреть на доску. Нужен другой оттенок — поменять значение в `render.js`, тестах и спеке, снова прогнать тесты и выкатить. Стас доволен — смержить PR и вернуть nb на master тем же скриптом без `BRANCH`: `../windows11-manager/data/scripts/deploy-pc.sh --no-build`. Он переключит ветку, обновит её и перезапустит менеджер. После ручного `git checkout` процессы продолжили бы работать на старом коде. Затем повторить проверку процессов из шага 3 и первый пункт шага 4.

Если проверка не прошла, вернуть nb на master той же командой и не мержить PR менеджера. Поле в дампе ccfzf при этом можно оставить: старый менеджер его не читает.

- [ ] **Step 6: уборка**

Убрать ссылку `node_modules` и удалить оба worktree, если ветки смержены и копии чистые. Обновить основной каталог менеджера на pc-virt: `git pull --ff-only`, если нет чужих правок.
