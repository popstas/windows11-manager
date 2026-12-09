# Долгий опрос `/claude-wt/slots`: план

> **For agentic workers:** REQUIRED SUB-SKILL: superpowers:executing-plans. Steps use checkbox (`- [ ]`) syntax.

**Goal:** `GET /claude-wt/slots?wait=<мс>` с `If-None-Match` держит запрос до смены кадра среднего ряда. Признак поддержки — `X-Slots-Wait`. Без `wait` всё как раньше.

**Architecture:** сторож тот же, что у кнопок ответов: `createAnswersWait` из `src/claude-wt/dock/answers-wait.js`. Его делаем настраиваемым: окно (`activeWindowId`) необязательно, частоту задают `checkMs` и `rebuildMs`. Сторож слотов пересобирает кадр через `dock.frame()` не чаще раза в 2000 мс, то есть с частотой прежнего опроса плагина. Мгновенно будит только смена меню «ещё» (`setMenuSession`, `onChange` у `createDock`). Обработчик ответов в `http-server.js` обобщается до `replyLongPoll`, слоты пользуются им же.

**Tech Stack:** Node 22, `node:http`, vitest.

**Spec:** нота «Хвосты claude-wt - head», «Дизайн», пункт 4; задание coord `co-wt-backlog` 09.12, пункт B1. Образец: windows11-manager #98.

## Global Constraints

- Бюджет опроса (AGENTS.md): в цикле нет ни `getWindows()`, ни номера рабочего стола. `dock.frame()` → `refresh()` → `claudeWtSessions()` → `getWindows()` и чтение сети (132–240 мс). Поэтому сторож слотов не крутит тик 100 мс и не собирает кадр раз в 1 с. Его частота — `SLOTS_REBUILD_MS = 2000`, прежний опрос плагина. Сам `refresh()` при этом читает сеть не чаще `streamdock.interval` (3 с). Нагрузка та же, что сейчас от плагина.
- От `cfg.intervalMs` частоту не берём: `interval: 0` в конфиге допустим и дал бы цикл без паузы.
- Кадр ждущему отдаётся только через `dock.frame()`: так его версия попадает в `served`, иначе нажатие получит 409.
- Картинка слота от активного окна не зависит (grep `render.js`, `session-slots.js`), поэтому `getActiveWindowId` сторожу слотов не нужен.
- Признак `X-Slots-Wait: 10000` стоит на каждом ответе `GET /claude-wt/slots`, и на 200, и на 304. Предел `wait` — `MAX_WAIT_MS` (10 с), общий.
- Будить ждущих при смене меню — не синхронно внутри `setMenuSession`: сборка задержала бы ответ `answers/more`. Служба оборачивает вызов в `setImmediate`.
- Прежние тесты `/claude-wt/slots` и `answers-wait` проходят без правок.

## Review Focus

- Смена данных сессии, например новый вопрос, приходит с прежней частотой, до ~2–4 с. Мгновенны только события службы (меню). Об этом строка «Внимание» в PR.
- `/claude-wt/slots` открыт не только loopback: чужие клиенты могут держать запросы. Каждый ждущий — один таймер, а тик сторожа один на всех. Предел `wait` 10 с.
- `refresh()` не прочитал сессии: кадр прежний, ждущий ждёт дальше и получает 304 по сроку. Ошибка только в логе, как сейчас.
- `dock.frame()` бросил внутри сторожа: ждущий получает 500, служба живёт. Тест в Task 2.
- Остановка службы: `slotsWait.stop()` вызывается до `httpServer.close()`. Тест в Task 3.

---

### Task 1: сторож без окна и с частотой из параметров

**Files:** `src/claude-wt/dock/answers-wait.js`, `src/claude-wt/dock/answers-wait.test.js`.

**Interfaces:** `createAnswersWait({ frame, activeWindowId?, checkMs = ACTIVE_CHECK_MS, rebuildMs = REBUILD_MS, now?, setTimer?, clearTimer? })`. Без `activeWindowId` окно считается неизменным, и кадр собирается по `rebuildMs`.

- [ ] Тест «без activeWindowId и с checkMs=rebuildMs=2000 — frame() не чаще раза в 2 с, смена версии будит ждущего на ближайшем тике». Фейковые таймеры: через 1999 мс `frame` не вызван, через 2000 мс вызван один раз. Сменили версию — ждущий получил кадр на 4000 мс.
- [ ] Прогнать: FAIL.
- [ ] Код: параметры `checkMs` и `rebuildMs` вместо констант в `tick` и `wait`, `activeWindowId` по умолчанию `() => null`. В комментарии к модулю — что им пользуется и сторож слотов.
- [ ] Прогнать файл: PASS, прежние тесты зелёные.

### Task 2: маршрут `/claude-wt/slots?wait=`

**Files:** `src/claude-wt/dock/slots.js`: константы `SLOTS_WAIT_HEADER = 'X-Slots-Wait'` и `SLOTS_REBUILD_MS = 2000`, опция `onChange` у `createDock`. `src/http-server.js`, `src/http-server.test.js`, `src/claude-wt/dock/slots.test.js`.

**Interfaces:**
- `createDock({ …, onChange = () => {} })`: `onChange()` зовётся, когда `setMenuSession` сменил версию `current`.
- `startHttpServer({ …, slotsWait = null })`.
- `replyLongPoll(req, res, { frame, waiter, header, body = (f) => f })` заменяет `replyAnswersFrame`, ответы зовут его с `WAIT_HEADER`.

- [ ] Тесты в `slots.test.js`: `setMenuSession` с группой — `onChange` вызван один раз. Повтор того же `id`/`nonce` или сессия без группы (версия та же) — не вызван.
- [ ] Тесты в `http-server.test.js`, блок «слоты: долгий опрос (?wait=)». Фейк `dock = { count, frame }` и настоящий `createAnswersWait({ frame: () => dock.frame(), checkMs: 50, rebuildMs: 50 })`. Случаи:
  - без `wait` — 200, затем 304, у обоих `x-slots-wait: 10000`, тело `{version, count, slots}` как раньше;
  - служба без `slotsWait` — признака нет, `wait` не держит;
  - `wait` и та же версия — держит, сменили версию → 200 с новым ETag;
  - срок вышел — 304 с прежней версией;
  - другая версия или без `If-None-Match` — 200 сразу;
  - `wait=abc` — без ожидания;
  - клиент ушёл — ждущий снят;
  - `frame()` бросил при ожидании — 500, следующий запрос работает;
  - `poke()` будит раньше `rebuildMs`.
- [ ] Прогнать: FAIL.
- [ ] Код:
  - `replyLongPoll` (бывший `replyAnswersFrame`, логика та же);
  - ветка `SLOTS` зовёт его с `frame: () => dock.frame()`, `waiter: slotsWait`, `header: SLOTS_WAIT_HEADER`, `body: (f) => ({ version: f.version, count: dock.count, slots: f.slots })`, внутри `try/catch` → лог и 500, если заголовки ещё не ушли;
  - `onChange` в `setMenuSession`: сравнить версию до и после `build()`.
- [ ] Прогнать: `npx vitest run src/http-server.test.js src/claude-wt/dock/` → PASS.

### Task 3: проводка в службе, документация

**Files:** `src/mqtt/service.js`, `src/mqtt/service.test.js`, `AGENTS.md` (раздел доски: маршрут слотов и «Долгий опрос»).

- [ ] Тест в `service.test.js`: у `GET /claude-wt/slots` есть `x-slots-wait: 10000`. Запрос с `wait` и своим ETag держится. Открыли меню через `POST /claude-wt/answers/more` у сессии с группой → 200 с новым ETag быстрее 2 с. Иначе — проверка `stop()`: ждущий получает 304 быстрее 500 мс. Фейк `winMan` — как в соседнем тесте долгого опроса ответов. Если группа в фейке не собирается дёшево, проверить только признак и `stop()`.
- [ ] Код:
  - `let slotsWait = null`;
  - `createDock({ …, onChange: () => setImmediate(() => slotsWait?.poke()) })`;
  - `slotsWait = dock ? createAnswersWait({ frame: () => dock.frame(), checkMs: SLOTS_REBUILD_MS, rebuildMs: SLOTS_REBUILD_MS }) : null`;
  - `slotsWait` передать в `startHttpServer`, `slotsWait?.stop()` — до `httpServer.close()`.
- [ ] AGENTS.md: абзац «Долгий опрос слотов» рядом с «Долгий опрос» — маршрут, признак, частота 2 с и почему, что будит сразу, совместимость.
- [ ] `npm test`, `npm run lint` — зелёные. Коммит.

### Task 4: деплой на Windows (делает coord после ока)

- Выкатка: `BRANCH=feat/slots-wait ./data/scripts/deploy-pc.sh --no-build`, потом плагин streamdock-http-button (пара, свой план).
- Проверка вживую на nb:
  - `curl -si http://127.0.0.1:9722/claude-wt/slots | grep -i x-slots-wait` → `10000`;
  - `curl -si -H 'If-None-Match: "<etag>"' 'http://127.0.0.1:9722/claude-wt/slots?wait=8000'` висит до 8 с и отвечает 304;
  - длинное нажатие на слот (меню «ещё») — средний ряд меняется сразу;
  - старый плагин без `wait` рисует как раньше.
