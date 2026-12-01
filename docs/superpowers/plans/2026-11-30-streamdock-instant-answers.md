# Мгновенная смена клавиш ответов Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** после нажатия клавиши ответа доска сразу показывает следующий шаг, ответы печатаются в фоне по очереди, при отказе доска откатывается.

**Architecture:** очередь живёт в менеджере. `press-queue.js` запускает нажатия по одному и хранит результаты, о терминале не знает. `answers.js` отделяет показанный шаг от подтверждённого и печатает. Плагин рисует ответ на нажатие сразу, результат ждёт отдельным запросом, после отката берёт кнопки обычным опросом.

**Tech Stack:** Node.js ESM, vitest. Новых зависимостей нет.

**Spec:** `docs/superpowers/specs/2026-11-30-streamdock-instant-answers-design.md` (в этом репозитории, читать целиком до начала).

> План написан до кода. После ревью часть правил изменилась, например паузы, проверки при приёме нажатия и опрос после отката. При расхождении верна спека.

## Global Constraints

- Репозитории и ветки:
  - **менеджер** — worktree `../windows11-manager-answers-queue`, ветка `feat/dock-answers-queue` от `efd66fcf`;
  - **плагин** — worktree `../streamdock-http-button-answers-queue`, ветка `feat/answers-queue` от `origin/master` (создаётся в задаче 5).
  - Основные каталоги не трогать.
- `node_modules` в worktree — симлинк на основной каталог. `.gitignore` его **не** прячет (там `node_modules/` со слешем). Добавлять в git только названные файлы, `git add -A` и `git add .` не использовать.
- Репозитории публичные: в коде, тестах, коммитах и PR нет имён машин, настоящих сессий и проектов, путей, секретов и личных данных. В тестах только выдуманное.
- Менеджер: комментарии и названия тестов по-русски. Плагин: комментарии, названия тестов и лог по-английски, как сейчас. Коммиты по-русски, conventional commits, подпись — по напоминанию своей сессии.
- Паузы: 100 мс, если показан вопрос; 500 мс, если показан Enter; 1000 мс после отката. Нажатие во время паузы отбрасывается, а не откладывается.
- Срок от приёма до отправки: 3000 мс. Ждать ответы в поле: до 500 мс, раз в 50 мс. Хранить 20 последних законченных результатов. Таймаут запроса результата в плагине: 10 с.
- Между последней проверкой (активное окно и срок) и `wezterm.send` нет ни одного `await`.
- Текст для терминала в запросе не приходит. Всё под `/claude-wt/answers` доступно только с этой машины. В `reason` только тексты из `answers.js`.
- Живые нажатия не отправлять: они печатают в активное окно. Мерж и выкатка — только по отдельному «ок» Стаса.

## Review Focus

1. Нажатие принято в тот момент, когда очередь закончила прошлое: оно печатается, а не остаётся в очереди навсегда (задача 1).
2. Результат запросили дважды или уже после конца печати: ответ один и тот же (задача 1).
3. Ответы серии перенеслись в поле на вторую строку: Enter всё равно их видит (задача 3).
4. После отказа «в поле не все ответы» Стас ждёт секунду и снова нажимает Enter: это уже одиночный Enter, он работает (задача 3).
5. Плагин закрыл соединение, не дождавшись результата: служба работает дальше, печать не прерывается (задача 4).

## Файлы

| Файл | Что делает |
|---|---|
| `src/claude-wt/dock/press-queue.js` (новый) | очередь и результаты, без терминала |
| `src/claude-wt/dock/answers.js` | показанный шаг, приём, паузы, печать, Enter после серии |
| `src/http-server.js` | маршрут результата |
| плагин: `opendeck/lib/claude-wt/answers.mjs` | показ сразу, ожидание результата, откат |

---

### Task 1: Очередь нажатий

**Files:**
- Create: `src/claude-wt/dock/press-queue.js`
- Test: `src/claude-wt/dock/press-queue.test.js`

**Interfaces:**
- Produces: `createPressQueue({ run, onFail, defer = setImmediate, keep = 20 })` → `{ add, last, result }`
  - `run(target): Promise<Outcome>`, `Outcome = { result: 'sent' | 'refused' | 'unclear' | 'dropped', reason?: string }`;
  - `onFail(): void` — вызывается синхронно после очистки очереди и до выдачи результатов;
  - `add(version: string, target: object): void` — первое нажатие запускает через `defer`, само `run` не зовёт;
  - `last(): object | null` — последнее нажатие в очереди, считая то, что сейчас печатается;
  - `result(version: string): Promise<Outcome> | null` — `null`, если такого нажатия очередь не помнит.

- [ ] **Step 1: Подготовить worktree**

```bash
cd ../windows11-manager-answers-queue
ln -s ../windows11-manager/node_modules node_modules
npx vitest run src/claude-wt/dock/answers.test.js
```
Expected: PASS, все тесты файла зелёные до правок.

- [ ] **Step 2: Написать падающие тесты.** В них `defer` складывает функции в массив, `run` возвращает управляемые промисы (`deferred`).
  - `add не запускает печать сам`: после `add('v1', a)` — `run` не вызван, `last() === a`; после `defer`-функции — `run` вызван один раз с `a`.
  - `печатает по одному и по порядку`: `add` v1, v2, v3 → работает только первое; `sent` у первого → запущено второе; порядок вызовов `[a, b, c]`; в конце `last() === null`.
  - `отказ первого, среднего и последнего` (`it.each` по индексу 0, 1, 2 и по `refused`, `unclear`): прежние — `sent`, сорвавшееся — свой результат с `reason`, следующие — `{ result: 'dropped' }`, для них `run` не вызван. `onFail` вызван один раз, внутри него `last() === null`, а ни один из результатов сорвавшегося и следующих ещё не выдан.
  - `run бросил исключение`: результат `{ result: 'unclear', reason: 'печать сорвалась: посмотрите на поле ввода' }`, `onFail` вызван, следующий `add` печатается.
  - `onFail бросил исключение`: результаты всё равно выданы, следующий `add` печатается.
  - `нажатие в момент окончания прошлого печатается` (Review Focus 1): в `.then` результата первого нажатия вызвать `add('v2', b)` → `run` получает `b`, его результат `sent`.
  - `результат до конца, после него и дважды — один и тот же` (Review Focus 2): `await result('v1')` до окончания, ещё раз параллельно и после него возвращают равные значения; `result('нет') === null`.
  - `помнит 20 законченных, незаконченные не забывает`: 21 законченное → `result` первого `null`, второго — есть; при `keep: 1` три нажатия в очереди не забываются, пока не закончены.

- [ ] **Step 3: Убедиться, что тесты падают**

Run: `npx vitest run src/claude-wt/dock/press-queue.test.js`
Expected: FAIL, модуль не найден.

- [ ] **Step 4: Написать `createPressQueue`.** Законченное нажатие уходит из очереди до выдачи его результата. Порядок при отказе: очистить очередь → `onFail()` в `try/finally` → выдать результат сорвавшегося, затем `dropped` остальных. Исключение из `onFail` гасится в очереди: необработанный отказ промиса уронил бы службу, а `frame()` свои ошибки пишет в лог сам.

- [ ] **Step 5: Проверить и закоммитить**

Run: `npx vitest run src/claude-wt/dock/press-queue.test.js && npx eslint src/claude-wt/dock/press-queue.js src/claude-wt/dock/press-queue.test.js`
Expected: PASS, замечаний нет.

```bash
git add src/claude-wt/dock/press-queue.js src/claude-wt/dock/press-queue.test.js
git commit -m "feat(dock): очередь нажатий с результатами"
```

---

### Task 2: Показанный шаг, приём и печать из очереди

**Files:**
- Modify: `src/claude-wt/dock/answers.js` (`look`, `replyAndPause`, `run`, `press`, комментарий в начале файла)
- Test: `src/claude-wt/dock/answers.test.js`

**Interfaces:**
- Consumes: `createPressQueue` из задачи 1.
- Produces: `createAnswers({ …нынешние, defer = setImmediate })` → `{ count, frame, press, result }`
  - `press(key, version): Promise<{ status: 200, body: { version, keys, queued: true } } | { status: 409, body: { version, keys } }>`. `reason` и `500` в ответе на нажатие больше не бывает;
  - `result(version): Promise<{ status: 200, body: Outcome } | { status: 404, body: { error: 'Unknown press' } }>`;
  - нажатие в очереди: `{ hwnd, sessionId, choicesId, step, key, action, acceptedAt, first }`, где `first` — очередь при приёме была пуста.

- [ ] **Step 1: Обновить помощники тестов.** В `setup()` передать `defer: (fn) => deferred.push(fn)` и вернуть `flush()`, который запускает и очищает накопленное. Добавить `pressDone(key, version = answers.frame().version)`: `press` → `flush()` → `result(version)`, возвращает `{ accepted, outcome, frame: answers.frame() }`. Если нажатие не принято, `outcome` равен `null`. `pressNow(key)`: сдвигает время на 1000 мс и зовёт `pressDone(key)`.

- [ ] **Step 2: Перевести старые тесты на `pressDone`, не ослабляя проверок.**
  - Было `409` с `reason` → `accepted.status === 200`, `outcome.result === 'refused'`, прежние проверки `reason`, лога, шага и отсутствия `send`. После отказа проверка «можно нажать снова» идёт через 1000 мс.
  - Было `500` → `outcome.result === 'unclear'`, остальное прежнее.
  - Было `200` с новым шагом → `outcome.result === 'sent'`, шаг из `frame`.
  - Проверка на утечку (`sess-`, `00000000`) относится и к `accepted.body`, и к `outcome`.
  - Тест «нажатие с новой версией, пока первое в работе, — отказ» заменить на тесты из шага 3. «Пауза считается от готового ответа» оставить, но с новыми паузами.

- [ ] **Step 3: Написать новые падающие тесты**
  - `следующий шаг отдан до начала печати`: после `await press(1, v)` без `flush()` — `status` 200, `queued` `true`, `labels(body)` равны `['2a', '2b', '2c', '']`, `calls` пуст, `claudeWtWindowChoices` ни разу не вызван с `fresh`.
  - `серия печатается по порядку`: `1a` → +100 мс → `2b` → +500 мс → Enter, всё до `flush()`. После приёма Enter клавиши пустые. `world.send` для ответов дописывает их текст в `world.box`. После `flush()` и трёх результатов `sent` тексты отправок равны `['1a ', '2b ', '\r']`.
  - `опрос во время печати не возвращает старый шаг`: в `world.on.list`, `getText` и `send` `labels(answers.frame())` равны `['2a', '2b', '2c', '']`, а версия не меняется с приёма до конца печати.
  - `отказ 1-го, 2-го и 3-го нажатия` (`it.each`, три вопроса): все три приняты до `flush()`, на нужном нажатии `world.raw` — экран без метки. Результаты `sent` до него, `refused` у него, `dropped` после; `sends()` только у прежних; доска показывает вопрос сорвавшегося нажатия, версия новая.
  - `окно сменилось, пришёл новый ответ или агент стал active посреди очереди` (`it.each`): второе нажатие `refused`, третье `dropped`, отправка одна. После возврата окна показан вопрос 2; при новом `choices.id` — вопрос 1 нового ответа.
  - `пока очередь не пуста, нажатие в другом окне получает 409 без причины`: после приёма `active = 20`, у `frame()` обычные кнопки окна 20, нажатие по его версии → 409 без `reason`, `sends()` пуст до `flush()`.
  - `паузы на границе`: вопрос — 99 мс → 409, 100 → 200; Enter — 499 → 409, 500 → 200; после `refused` и после `unclear` — 999 → 409, 1000 → 200. Везде отброшенное нажатие не печатается и после конца паузы.
  - `одна версия не срабатывает дважды`: второе нажатие с ней и через 1000 мс получает 409, отправка одна.
  - `срок 3 с`: при `world.on.getText`, который сдвигает время так, что от приёма прошло 3000 мс, — `sent`; 3001 — `refused` с причиной `нажатие ждало слишком долго`, `send` не вызван. То же для второго нажатия, если время ушло на первое.
  - `неясная отправка посреди очереди`: текст виден в поле → следующее печатается; не виден → `unclear`, следующее `dropped`, повторной отправки нет.
  - `результат неизвестной версии, undefined и отброшенного нажатия — 404`.
  - `журнал`: в строках есть `queue 250 мс`, если между приёмом и `flush()` прошло 250 мс. Порядок полей: `queue, check, list, get-text, send, loop`. За циклом следят только во время печати: `watchLoop` вызван после `flush()`, а не при приёме.

- [ ] **Step 4: Убедиться, что новые тесты падают**

Run: `npx vitest run src/claude-wt/dock/answers.test.js`
Expected: FAIL, нет `answers.result` и `queued`.

- [ ] **Step 5: Изменить `answers.js`**
  - `const PAUSE_MS = { option: 100, enter: 500, rollback: 1000 }`, `const MAX_AGE_MS = 3000`. Вместо `pausedAt` — `pausedUntil`. После принятого нажатия пауза выбирается по `current.view.actions[0]?.kind`, у пустых клавиш — `option`. Отсчёт начинается после построения кадра.
  - Показанный шаг в `look()`: если `queue.last()` совпадает по `hwnd`, `sessionId` и `choicesId` — его `step + 1`, иначе `stepOf(...)`. Вызов `stepOf` остаётся в обоих случаях.
  - `press` отказывает, если версия или клавиша не подходит, идёт пауза или `queue.last()` от другой тройки. `busy` удалить. Порядок принятого нажатия: сменить версию → `queue.add(version, target)` → `frame()` → пауза. Всё синхронно.
  - `run(target)` возвращает `Outcome` и кадров больше не строит. Слежение за циклом включается в нём. Срок проверяется вместе с активным окном прямо перед `send`. Тексты причин прежние, новая одна — `нажатие ждало слишком долго`.
  - `onFail`: `current = null` → `frame()` → `pausedUntil = now() + 1000`. Сброс `current` нужен, чтобы версия сменилась и тогда, когда вид не изменился.
  - Комментарий в начале файла привести в соответствие: нажатие принимается сразу, печатается позже, одна версия срабатывает один раз.

- [ ] **Step 6: Проверить и закоммитить**

Run: `npx vitest run src/claude-wt src/mqtt && npx eslint src/claude-wt/dock`
Expected: PASS, замечаний нет.

```bash
git add src/claude-wt/dock/answers.js src/claude-wt/dock/answers.test.js
git commit -m "feat(dock): следующий вопрос сразу, ответы печатаются по очереди"
```

---

### Task 3: Enter сразу после ответов

**Files:**
- Modify: `src/claude-wt/dock/answers.js` (`run`, `checkScreen`)
- Test: `src/claude-wt/dock/answers.test.js`

**Interfaces:**
- Consumes: поля `first` и `acceptedAt` нажатия из задачи 2.
- Produces: `createAnswers({ …, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) })`. Наружу ничего не меняется.

**Правило.** Серия — `{ sessionId, choicesId, text, at }`. Успешно отправленный ответ (и тот, что найден в поле после неясной отправки) начинает новую серию, если у него `first` или другая сессия или `choicesId`. Иначе его текст добавляется к серии. `at` — время отправки. Enter сверяется с серией, если она от той же сессии и `choicesId` и верно одно из двух: `!target.first` или `target.acceptedAt - series.at < 500`.

- [ ] **Step 1: Написать падающие тесты.** В них `sleep` сдвигает `world.time` и вызывает `world.on.sleep`. Если не сказано иное, серия — `1a`, `2b` и Enter, все приняты до `flush()`.
  - `ответы уже в поле`: `box = '1a 2b'` → Enter `sent`, `sleep` не вызван.
  - `ответы появились позже`: поле сначала пустое, после двух `sleep` — `'1a 2b'` → `sent`, оба раза `sleep(50)`; перед отправкой Enter `checkSession` выполнен второй раз (два вызова с `fresh` на этот Enter).
  - `ответы не появились` (`it.each`: пустое поле; `'1a'`; `'2b'`; `'1a 2b и ещё'`): `refused` с причиной `в поле ввода не все ответы`, Enter не отправлен, ждали 500 мс, на доске снова Enter.
  - `ответы перенеслись на вторую строку поля` (Review Focus 3): `'1a\n  2b'` → `sent`.
  - `пока ждали, сменилось окно, пришёл новый ответ, агент стал active, вместо поля открылся диалог` (`it.each`): `refused`, Enter не отправлен.
  - `срок 3 с действует и на ожидание`: на чтение экрана ушло столько, что к отправке прошло больше 3000 мс, — `refused`, причина `нажатие ждало слишком долго`.
  - `одиночный Enter с дописанным текстом`: серия закончена, Enter принят через 500 мс после отправки последнего ответа, `box = '1a 2b и ещё'` → `sent`, `sleep` не вызван. Через 499 мс — `refused`. Приём Enter на 499-й мс возможен, если отправка закончилась позже показа Enter: в тесте `world.on.send` сдвигает время.
  - `Enter после отката` (Review Focus 4): первый Enter — `refused` с `в поле ввода не все ответы`, через 1000 мс второй с `box = '1a'` → `sent`.
  - `новая серия не помнит старую`: серия для `c1`, затем новый ответ `c2` с одним вопросом, `1a` и Enter, `box = '1a'` → `sent`.

- [ ] **Step 2: Убедиться, что тесты падают**

Run: `npx vitest run src/claude-wt/dock/answers.test.js -t "Enter"`
Expected: FAIL: без новой проверки Enter отправляется, хотя в поле не все ответы.

- [ ] **Step 3: Добавить серию и ожидание.** Константы: `SERIES_MS = 500`, `WAIT_MS = 500`, `WAIT_STEP_MS = 50`.
  - Сравнение: `squash(box).endsWith(squash(series.text))`.
  - Для Enter с серией пустое поле — не отказ, а повод подождать. Остальные проверки экрана делаются после каждого чтения, в том числе «нет поля ввода» и метки.
  - Если экран перечитывался, после ожидания синхронно повторяется `check()`. Затем сразу, без `await`, идут последняя проверка окна и срока и `send`.
  - Время ожидания пишется в лог как `wait N мс`, только если оно было.

- [ ] **Step 4: Проверить и закоммитить**

Run: `npx vitest run src/claude-wt/dock && npx eslint src/claude-wt/dock`
Expected: PASS, замечаний нет.

```bash
git add src/claude-wt/dock/answers.js src/claude-wt/dock/answers.test.js
git commit -m "feat(dock): Enter из очереди ждёт все ответы в поле"
```

---

### Task 4: Маршрут результата и документация менеджера

**Files:**
- Modify: `src/http-server.js` (`handleAnswers`), `AGENTS.md` (раздел «Кнопки ответов на той же доске»)
- Test: `src/http-server.test.js`

**Interfaces:**
- Consumes: `answers.press` и `answers.result` из задачи 2.
- Produces: `GET /claude-wt/answers/result?v=<version нажатия>` → тело и статус из `answers.result`, `Cache-Control: no-store`.

- [ ] **Step 1: Написать падающие тесты.** В заглушку `answers` добавить `result: vi.fn()`.
  - `GET result отдаёт статус и тело из result()` (`it.each`: 200 `{ result: 'sent' }`; 200 `{ result: 'refused', reason: 'придуманная причина' }`; 404 `{ error: 'Unknown press' }`): заголовок `no-store`, `result` вызван один раз с `'v1'`. Без `v` он получает `undefined`.
  - В `PATHS` добавить `['GET', '/result?v=v1']` и `['GET', '/result/?v=v1']`; в тестах на 403 проверить, что `result` не вызван.
  - `POST result — 404`, `result` не вызван.
  - `пока результат ждут, другие запросы работают`: `result` не закончен, `GET` кнопок → 200.
  - `клиент ушёл, не дождавшись результата` (Review Focus 5): запрос прерван через `AbortController`, после этого `result` закончился → в `logged` нет ошибок, следующий `GET` → 200.
  - `исключение в result()` — 500 без текста исключения, он есть только в логе.
  - В тесте «answers: null» `GET /result` → 405. Проверку `500` из `press()` удалить: такого ответа больше нет. Исключение в `press()` по-прежнему даёт 500.

- [ ] **Step 2: Убедиться, что тесты падают**

Run: `npx vitest run src/http-server.test.js`
Expected: FAIL: `GET /result` отвечает 405.

- [ ] **Step 3: Добавить маршрут в `handleAnswers`** после проверки доступа. Версию берёт `pressVersion(req.url)`.

- [ ] **Step 4: Обновить `AGENTS.md`.** Пункты «Маршруты» и «Версия на одно нажатие» привести к спеке:
  - ответ на нажатие — 200 с `queued` или 409 без причины, маршрут `result` и его ответы;
  - показанный и подтверждённый шаг, очистка очереди при отказе;
  - паузы 100, 500 и 1000 мс, срок 3 с, отсчёт от готового ответа;
  - Enter после серии.

- [ ] **Step 5: Прогнать всё и закоммитить**

Run: `npx vitest run && npm run lint && git diff --check`
Expected: PASS. До начала было 2639 тестов и 15 пропущенных, пропущенных должно остаться 15.

```bash
git add src/http-server.js src/http-server.test.js AGENTS.md docs/superpowers
git commit -m "feat(http): результат нажатия клавиши ответа"
```

---

### Task 5: Плагин

**Files (worktree плагина):**
- Modify: `opendeck/lib/claude-wt/answers.mjs`, `README.md` (раздел про клавиши «Claude answer», строки около 219–235), `AGENTS.md` (строки около 133), `docs/superpowers/specs/2026-11-30-claude-wt-answers-design.md` (одна ссылка в начале)
- Test: `opendeck/lib/claude-wt/answers.test.mjs`

**Interfaces:**
- Consumes: `200 { version, keys, queued: true }` и `GET /claude-wt/answers/result?v=…` из задач 2 и 4.
- Produces: внешний API контроллера не меняется. `handle(keyUp)` завершается, когда нарисован ответ на нажатие, и результата не ждёт.

- [ ] **Step 1: Подготовить worktree**

```bash
git -C ../streamdock-http-button fetch origin
git -C ../streamdock-http-button worktree add -b feat/answers-queue ../streamdock-http-button-answers-queue origin/master
cd ../streamdock-http-button-answers-queue
ln -s ../streamdock-http-button/node_modules node_modules
npm test
```
Expected: PASS до правок. Если что-то падает, записать в отчёт и не чинить.

- [ ] **Step 2: Написать падающие тесты.** В `fakeManager` добавить `result: async () => ({ status: 200, body: { result: 'sent' } })` для URL с `/answers/result?`. `gets()` эти запросы не считает, для них есть `results()`.
  - `draws the next step and takes presses before the result`: `result` не закончен, `press(1)` вернул `{ ...frame('v2', '2a', '2b'), queued: true }` → показано `2a`, следующий `press(1)` отправлен с `v=v2`. Результаты запрошены для `v1` и `v2`, по одному разу.
  - `sent: one log line, no alert, no extra poll`.
  - `refused and unclear: alert on the pressed key and one poll` (`it.each`): показаны кнопки из этого опроса.
  - `dropped: no alert, one poll`.
  - `404, unreadable body, network error and timeout: alert and one poll` (`it.each`).
  - `a rollback during another press polls after that press`: результат `refused` пришёл, пока второй `POST` ждёт ответа. До него опроса нет. Потом `POST` вернул старый показанный шаг → следом ровно один опрос, на доске его кнопки.
  - `a poll started before the rollback does not bring the old step back`.
  - `an old manager without queued works as before`: запросов результата нет, лог прежнего вида.
  - `409 asks for no result`.
  - `a key that is gone gets no alert; without visible keys there is no poll`.
  - `a key pushed before the step changed and released after is not sent`: и при показе следующего шага, и при откате.
  - `logs a press dropped while the previous one is not answered`: `${BASE}: press of key 2 dropped: the previous press is not answered yet`.
  - Лог, точные строки:
    - `${BASE}: press of key 1 shown in 12 ms, setImage for keys: 1, 2`
    - `${BASE}: press of key 1 sent in 150 ms`
    - `${BASE}: press of key 1 rolled back in 150 ms: refused (the window changed)`
    - `${BASE}: press of key 1 rolled back in 150 ms: dropped`
    - при сбое запроса: `${BASE}: press of key 1 rolled back in 150 ms: no result (<текст ошибки>)`, для `404` текст ошибки — `unknown press`.
  - `gives the result 10 s`: `AbortSignal.timeout` вызван с `[1500], [10000], [10000]`.

- [ ] **Step 3: Убедиться, что тесты падают**

Run: `npx vitest run opendeck/lib/claude-wt/answers.test.mjs`
Expected: FAIL: запросов результата нет.

- [ ] **Step 4: Изменить `answers.mjs`**
  - `watchResult(manager, { version, context, key, startedAt }): Promise<void>` — `GET` с `cache: 'no-store'` и `AbortSignal.timeout(PRESS_TIMEOUT_MS)`. Запускается без `await` и сам ловит все ошибки. `showAlert` — только если `keys.has(context)`.
  - `refresh(manager)`: нет таймера опроса → ничего; `manager.pressing` → `manager.refresh = true`; иначе `poll(manager)`. В `finally` нажатия, после `pressing = false`, отложенный опрос запускается один раз.
  - Кнопки из результата не берутся, даже если они там есть.

- [ ] **Step 5: Обновить документацию.** В `README.md` и `AGENTS.md`: следующий шаг показывается сразу, результат приходит отдельно, при откате появляется ошибка и идёт опрос, в лог попадают `shown` и `sent`. В начало старой спеки добавить строку: приём нажатия, паузы и ответ на него теперь описаны в windows11-manager, `docs/superpowers/specs/2026-11-30-streamdock-instant-answers-design.md`.

- [ ] **Step 6: Прогнать всё и закоммитить**

Run: `npm test && npm run build:opendeck && git diff --check && git status --short`
Expected: PASS, сборка без ошибок. В `git status` только изменённые файлы задачи и `?? node_modules`.

```bash
git add opendeck/lib/claude-wt/answers.mjs opendeck/lib/claude-wt/answers.test.mjs README.md AGENTS.md docs/superpowers/specs/2026-11-30-claude-wt-answers-design.md
git commit -m "feat(opendeck): следующий вопрос сразу, результат нажатия отдельно"
```

---

### Task 6: Проверка вместе и PR

**Files:** менять только то, что понадобится для исправлений.

- [ ] **Step 1: Проверить плагин с менеджером без терминала.** Временный скрипт вне репозиториев поднимает настоящий `startHttpServer` с настоящим `createAnswers`, поддельными `winMan` и `wezterm` (каждый вызов по 100 мс) и настоящий `createAnswersController`. Порт 0, окна и `wezterm.exe` не используются. Проверить:
  - серия `1a`, `2b`, Enter: порядок отправок верный, каждый шаг показан раньше, чем отправлен ответ;
  - отказ второго из трёх нажатий: доска вернулась ко второму вопросу раньше обычного опроса (2 с), ошибка появилась один раз;
  - новый плагин со старым `answers.js` и `http-server.js` из `efd66fcf`: одно нажатие работает как раньше.

  Скрипт не коммитить. В отчёт — время `shown` и `sent` и порядок отправок.

- [ ] **Step 2: Независимая проверка обеих веток.** Отдельно проверить:
  - между последней проверкой и `send` нет `await`;
  - отказ и исключение не оставляют очередь зависшей;
  - Enter не отправляется, если в поле не все ответы серии;
  - откат в плагине не перезаписывается опоздавшим ответом;
  - `reason` не содержит чужого текста.

  Найденные ошибки исправить: сначала падающий тест, затем отдельный коммит.

- [ ] **Step 3: Проверить приватность.** Просмотреть `git diff origin/master...HEAD` и тексты коммитов обеих веток по правилу публичных репозиториев.

- [ ] **Step 4: Запушить ветки и открыть два PR.** В каждом указать второй PR и порядок выкатки: сначала плагин, затем менеджер. Перечислить, что проверено и что нет, и добавить чек-лист из пяти живых проверок спеки. **Не мержить и не выкатывать**, это решает Стас.
