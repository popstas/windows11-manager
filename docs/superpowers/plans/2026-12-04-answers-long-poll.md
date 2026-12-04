# Долгий опрос кнопок ответов доски — план

> **For agentic workers:** REQUIRED SUB-SKILL: superpowers:executing-plans. Шаги — чекбоксы `- [ ]`.

**Goal:** верхний ряд доски StreamDock меняется ≤ ~200 мс после смены активного окна: менеджер держит
`GET /claude-wt/answers?wait=8000` до смены кадра, плагин сразу шлёт следующий запрос.

**Architecture:** в менеджере новый модуль `dock/answers-wait.js` — ждущие запросы и сторож кадра (раз в
100 мс `getActiveWindowId`, полная сборка кадра на смене окна и раз в 1 с, таймеры только пока есть ждущие).
`http-server.js` при `wait` и совпавшем `If-None-Match` ставит запрос в ждущие; каждый ответ на
`GET /claude-wt/answers` несёт `X-Answers-Wait: 10000`. Плагин (`answers.mjs`) по этому заголовку
переходит с `setInterval` на цикл запросов с `wait=8000`; без заголовка — прежний опрос раз в 2 с.

**Tech Stack:** Node ESM, vitest; плагин — ESM под node OpenDeck (v22 на nb), без сборщика.

**Spec:** нота `~/projects/text/obsidian/home/Notes/claude-wt/Быстрое переключение верхнего ряда доски.md`,
раздел «Спека»; уточнение Стаса 04.12 (3a): `wait` ровно 8000, логика «устарело» не меняется.

## Global Constraints

- `wait` плагина — ровно `8000` мс (решение 3a); `STALE_AFTER_MS = 9000` и его логика не меняются.
- Без `wait` (старый плагин) — ответ менеджера сразу, как сейчас (200 или 304).
- В цикле никаких `getWindows()` (AGENTS.md, «claude-wt polling budget»); сторож зовёт только
  `getActiveWindowId()` (`GetForegroundWindow`) и `answers.frame()`.
- Ждущих нет — таймеров нет. Клиент закрыл соединение — ждущий снят, его таймер снят.
- Нажатия, версии, `seq`, `refresh`, откаты плагина — семантика прежняя. Слоты (`controller.mjs`) не трогать.
- Мерж и деплой не делать.

## Review Focus

1. Клиент рвёт соединение во время ожидания (перезапуск OpenDeck) — ждущий снят, после последнего ждущего
   таймер сторожа не тикает (тест в задаче 1 и 2).
2. Окно сменилось и вернулось назад за <100 мс — кадр тот же, ответа нет; версия всё равно новая, если
   `frame()` её сменил (`answers.frame` сам решает), — ждущий получает новый кадр (тест задачи 1).
3. `frame()` бросил — ждущие получают 500, сторож остановлен, следующий запрос работает (тест задачи 1/2).
4. Нажатие, пока висит долгий запрос: ответ долгого опроса со старым `seq` отбрасывается, цикл не
   останавливается (тест задачи 4).
5. Менеджер сменил версию на лету (выкатка старого/нового) — плагин переключает режим по заголовку в любую
   сторону (тест задачи 4).

---

### Task 1: `createAnswersWait` — ждущие и сторож кадра (windows11-manager)

**Files:** Create `src/claude-wt/dock/answers-wait.js`, Test `src/claude-wt/dock/answers-wait.test.js`

**Interfaces — Produces:**
- `createAnswersWait({ frame, activeWindowId, now = Date.now, setTimer = setTimeout, clearTimer = clearTimeout })`
  → `{ wait(version: string, ms: number): { promise: Promise<Frame|null>, cancel(): void }, poke(): void, stop(): void, size(): number }`.
  `null` — истёк срок (ответ 304). Отказ промиса — исключение `frame()`.
- Константы: `ACTIVE_CHECK_MS = 100`, `REBUILD_MS = 1000`, `MAX_WAIT_MS = 10000`, `WAIT_HEADER = 'X-Answers-Wait'`.

- [ ] Тесты (фальшивые таймеры через `setTimer`/`clearTimer`, `now`):
  - `ждёт до срока и отдаёт null` — `wait('v1', 8000)`, кадр не меняется → после 8000 мс `null`, таймеров 0.
  - `смена окна — сборка сразу` — `activeWindowId` 1→2 на тике 100 мс, `frame` даёт `v2` → промис = кадр `v2`,
    `frame` вызван один раз за тик; окно то же → `frame` не зовётся до 1000 мс.
  - `сборка раз в REBUILD_MS` — окно то же, через 1000 мс `frame` даёт `v2` → кадр.
  - `кадр той же версии — ждёт дальше`.
  - `cancel снимает ждущего и таймеры` — после `cancel` `size() === 0`, ни одного живого таймера.
  - `нет ждущих — нет проверок` — без `wait` `activeWindowId` не вызывается ни разу.
  - `несколько ждущих с разными версиями` — каждому своё.
  - `frame бросил — ждущие отклонены, сторож встал`.
  - `poke собирает кадр сразу`; `stop` отдаёт всем `null` и снимает таймеры.
- [ ] Реализация: сторож — цепочка `setTimer(tick, ACTIVE_CHECK_MS)`, заводится с первым ждущим (тогда же
  запоминаются `activeWindowId()` и `now()` как последняя сборка: кадр только что собрал обработчик), гаснет
  с последним. `ms` обрезается до `MAX_WAIT_MS`.
- [ ] `npx vitest run src/claude-wt/dock/answers-wait.test.js` — PASS. Коммит `feat(dock): ждущие запросы кадра ответов`.

### Task 2: `GET /claude-wt/answers?wait=` в http-server и служба

**Files:** Modify `src/http-server.js` (`replyFrame`, `handleAnswers`, `startHttpServer`), `src/mqtt/service.js`
(создать `createAnswersWait`, передать `answersWait`, `stop()` до `httpServer.close()`),
`src/claude-wt/dock/answers.js` (опция `onChange`, зовётся, когда фон дочитал диалог). Test `src/http-server.test.js`,
`src/claude-wt/dock/answers.test.js`.

**Interfaces — Consumes:** Task 1. **Produces:** заголовок `X-Answers-Wait: 10000` на каждом ответе
`GET /claude-wt/answers` (200 и 304), если служба завела `answersWait`.

- [ ] Тесты http (настоящий сервер на порту 0, `answersWait` — настоящий модуль с фальшивым `frame`):
  - `без wait — как раньше`: 200, затем 304 по `If-None-Match`, сразу; заголовок `x-answers-wait: 10000`.
  - `wait и совпавшая версия — держит до смены кадра`: ответ 200 с новым кадром после смены.
  - `wait истёк — 304` (wait=50).
  - `wait и другая версия — 200 сразу`; `wait без If-None-Match — 200 сразу`.
  - `wait=abc / 0 / -5 — без ожидания`; `wait больше 10000 обрезан` (через шпиона `answersWait.wait`).
  - `клиент закрыл соединение — ждущий снят` (`size() === 0` после `req.destroy()`).
  - `frame бросил во время ожидания — 500`.
  - 403 для чужого адреса — до ожидания (существующие тесты).
- [ ] Тест answers.js: `onChange зовётся после чтения диалога`.
- [ ] `npm test` — PASS. Коммит `feat(dock): долгий опрос кнопок ответов (wait, X-Answers-Wait)`.

### Task 3: AGENTS.md менеджера

- [ ] «Маршруты» и абзац про отсутствие фонового опроса: `wait`, предел 10 с, заголовок, сторож 100 мс / 1 с,
  без ждущих таймеров нет. Коммит `docs: долгий опрос кнопок ответов`.

### Task 4: цикл долгого опроса в плагине (streamdock-http-button)

**Files:** Modify `opendeck/lib/claude-wt/answers.mjs`, Test `opendeck/lib/claude-wt/answers.test.mjs`.

**Interfaces — Consumes:** заголовок `x-answers-wait` (Task 2). **Produces:** `LONG_POLL_WAIT_MS = 8000`
(экспорт из `answers.mjs`).

- [ ] Тесты (фальшивый менеджер получает флаг `long`: отвечает с заголовком и держит запрос с `wait` до
  ручного `deferred`):
  - `старый менеджер — опрос раз в 2 с, без wait` (URL без `?wait`, `setInterval` 2000) — существующие тесты
    и один явный.
  - `новый менеджер — первый запрос без wait, дальше цикл с wait=8000`, `setInterval` не заведён.
  - `ответ цикла — отрисовка и сразу следующий запрос`; `304 — следующий запрос с тем же If-None-Match`.
  - `таймаут запроса цикла 9500` (шпион `AbortSignal.timeout`: 8000 + `POLL_TIMEOUT_MS`).
  - `ошибка — пауза 2 с (setTimeout 2000), затем снова запрос`; метка «устарело» — как раньше, по 9 с.
  - `нажатие во время висящего запроса: его ответ отброшен по seq, цикл идёт дальше`.
  - `refresh (откат) в цикле — висящий запрос прерван, новый уходит сразу, без строки об ошибке`.
  - `клавиши пропали — запрос прерван, цикл встал, таймеров нет`.
  - `заголовок пропал (откат менеджера) — переход на опрос раз в 2 с`; `появился в опросе раз в 2 с — переход на цикл`.
- [ ] Реализация: на менеджере `long`, `polling`, `abort` (свой `AbortController`, к нему привязан
  `AbortSignal.timeout`, без `AbortSignal.any`), `pauseTimer`. `poll` возвращает исход
  (`'long' | 'short' | 'error' | 'dropped'`); цикл — `async` функция, которая продолжает на любом исходе,
  кроме `short` (уходит в `setInterval`) и остановки.
- [ ] `npx vitest run opendeck/lib/claude-wt/answers.test.mjs` — PASS.
- [ ] e2e (`opendeck/claude-wt-plugin.e2e.test.mjs`): фальшивый менеджер с заголовком — смена кадра доходит до
  `setImage` быстрее 2 с. Коммит `feat(opendeck): долгий опрос кнопок ответов`.

### Task 5: версия, документация плагина

- [ ] `VERSION = '1.4.0'` в `ids.mjs`, `claude-wt-manifest.test.mjs`; коммит `chore(opendeck): claude-wt 1.4.0`.
- [ ] README (контракт опроса ответов) и AGENTS.md: заголовок, `wait=8000`, откат на 2 с. Коммит `docs: долгий опрос`.

### Task 6: PR в оба репо

- [ ] `npm test` в обоих, пуш веток `feat/answers-long-poll`, два PR со ссылками друг на друга. Мерж и выкатку
  делает coord.

### Task 7: Деплой на Windows (делает coord после ока)

- Выкатка: сначала менеджер (`BRANCH=feat/answers-long-poll ./data/scripts/deploy-pc.sh --no-build`), затем
  плагин (`data/scripts/deploy-opendeck.sh --plugin claude-wt --reload`). Порядок любой безопасен: обе пары
  совместимы.
- Проверка: в логе плагина `pro.popstas.claude-wt.sdPlugin.log` после переключения окна `answers version …`
  через ≤200 мс (проба head: активное окно раз в 100 мс + лог), 5+ переключений клавишей доски и Alt+Tab; в
  простое — запрос раз в 8 с (304), нагрузка службы не выросла.
