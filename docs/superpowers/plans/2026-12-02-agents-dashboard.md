# HTTP-дашборд агентов. План

> **For agentic workers:** REQUIRED SUB-SKILL: superpowers:executing-plans (исполнитель один, задачи последовательные). Шаги — чекбоксы `- [ ]`.

**Goal:** `GET /claude-wt/dashboard` на порту 9722 отдаёт готовый HTML: живые сессии claude-wt деревом head -> coord -> children, блоки залиты цветом статуса доски, в каждом крупное кольцо контекста с `?`/`>`.

**Architecture:** две чистые функции (дерево из списка сессий, HTML из дерева) и тонкая фабрика `createDashboard({ winMan })`, которую `src/mqtt/service.js` передаёт в `startHttpServer` так же, как `dock`. Статус, цвета, пороги кольца и метки берутся из модулей доски (экспорт, не копия).

**Tech Stack:** Node.js ESM, `node:http`, vitest.

**Spec:** `docs/superpowers/specs/2026-12-02-agents-dashboard-design.md` — прочитать целиком. Вид (решение Стаса 4a, 02.12: одобрен как есть) — демо `/home/popstas/projects/js/windows11-manager/.superpowers/brainstorm/3698891-1796244748/content/dashboard-v2.html` (в gitignore, только по абсолютному пути из основной копии). В демо дерево рисует JS, у нас HTML собирает сервер; CSS, размеры колец (76/52/42 по глубине), шрифты и сетку брать из демо.

## Global Constraints

- Страница без JS: `<meta http-equiv="refresh" content="3">`, заголовки `Content-Type: text/html; charset=utf-8`, `Cache-Control: no-store`.
- Только живые сессии (`open: true`). Закрытых нет.
- Статус — `slotStatus` (`src/claude-wt/ha/session-slots.js`), решение Стаса 1b: просмотренный вопрос/ревью серый (`idle`).
- Цвета — `BG`, `BG_CHILDREN`, `RING_FILL`, `contextLevel`, `CONTEXT_LEVELS`, `MARK_ASKS`, `MARK_SHELL`, `shortTitle`, `esc` из `src/claude-wt/dock/render.js`. Не экспортируемые сейчас — экспортировать. Ни одного hex-цвета статуса/кольца/метки в коде дашборда.
- Метка: `?` важнее `>` (как `ringMark`).
- Имя: `shortTitle` (срезан `-head`). Проект: `basenameOfCwd(cwd)`; у ребёнка не показывается, если совпадает с проектом родителя (как в демо).
- Всё, что пришло из сессий (имя, проект), экранируется `esc`.
- Пустой список — крупная надпись «нет живых сессий».
- Внизу справа мелко: имя хоста и «обновлено HH:MM:SS» (как в демо).
- Ничего наружу нового: без авторизации, правил брандмауэра не добавлять.

## Review Focus

1. `claudeWtSessions` вернул `{ ok: false, reason }` (claudeWt выключен) или бросил — страница 200 с текстом причины (экранированным) и тем же meta refresh, сервер не падает. Тест в Task 3.
2. Петля в `headId` (a -> b -> a, обе живые) или сессия сама себе родитель — обе на странице, без зависания и без дублей. Тест в Task 1.
3. `agentContextPct` 0, 100, отсутствует, больше 100 — кольцо рисуется без NaN, дуга 100% — целый круг (как `ring` доски). Тест в Task 2.
4. Имя/проект с `<`, `&`, `"` и пустой `cwd` — экранировано, разметка не ломается. Тест в Task 2.
5. Сервер запущен без `dashboard` (старый вызов `startHttpServer`) — `/claude-wt/dashboard` 404, остальные GET/POST как раньше. Тест в Task 3.

---

### Task 1: `headId` в списке сессий и дерево

**Files:**
- Modify: `src/claude-wt/view-helpers.js` (`buildSessionList`: поле `headId: heads[id] ?? null`)
- Create: `src/claude-wt/dashboard/tree.js`
- Test: `src/claude-wt/dashboard/tree.test.js`, дополнить тест `buildSessionList` (рядом с существующими тестами view-helpers)

**Interfaces:**
- Produces: каждая сессия `claudeWtSessions()` несёт `headId: string|null`.
- Produces: `buildTree(sessions: Session[]) -> Node[]`, `Node = { session: Session, children: Node[] }`. В дерево идут только `open: true`. Корни — живые без живого родителя. Порядок детей и корней — порядок входного списка.

- [ ] **Step 1: Тесты**
  - `buildSessionList` кладёт `headId` из `heads`, у сессии без записи — `null`.
  - `buildTree`: вложенность (head -> coord -> 2 ребёнка), глубина 3 (`h -> c -> k` даёт `roots[0].children[0].children[0]`), сирота (родитель закрыт или отсутствует) становится корнем, закрытые не попадают, порядок сохраняется, петля a<->b и self-parent — каждая сессия ровно один раз.
- [ ] **Step 2:** `npx vitest run src/claude-wt` — новые тесты падают.
- [ ] **Step 3:** Реализация. Петля: узел, чья цепочка предков возвращается к нему, становится корнем (обход с `visited`).
- [ ] **Step 4:** Тесты зелёные.
- [ ] **Step 5:** Коммит `feat(dashboard): дерево живых сессий по headId`.

### Task 2: HTML дашборда

**Files:**
- Modify: `src/claude-wt/dock/render.js` (экспорт констант и `shortTitle`, `contextLevel`; поведение доски не меняется)
- Modify: `src/claude-wt/dock/slots.js` — вынести условие «idle-родитель с работающими потомками» из `markedSlots` в экспортируемую `childrenActiveFor(session, status) -> boolean`, `markedSlots` вызывает её (одно правило на доску и дашборд)
- Create: `src/claude-wt/dashboard/render.js`
- Test: `src/claude-wt/dashboard/render.test.js`

**Interfaces:**
- Consumes: `Node` из Task 1.
- Produces: `dashboardHtml(roots: Node[], { now: Date, host: string, error?: string }) -> string`.

- [ ] **Step 1: Тесты** (фон узнавать по `BG.*` из render.js доски, не по строкам hex)
  - блок `active`/`question`/`review` залит `BG.active`/`BG.question`/`BG.review`; просмотренный вопрос (`agentSeen: true`) — `BG.idle`;
  - idle-родитель с `agentChildrenActive: true` — `BG_CHILDREN`;
  - `agentAsks: true, agentShell: true` — в кольце `?` и `MARK_ASKS.color`, не `>`; только shell — `&gt;` и `MARK_SHELL.color`;
  - `title: 'agents-dashboard-head'` — в HTML `agents-dashboard`, нет `-head`;
  - `title: '<b>x&y'` — `&lt;b&gt;x&amp;y`, нет `<b>`;
  - ребёнок внутри блока родителя (вложенный `.kids`), проект ребёнка скрыт при совпадении с родительским;
  - `contextPct` 0/100/150/undefined — нет `NaN`;
  - пустой список — «нет живых сессий»; `error` — текст ошибки экранирован;
  - есть `<meta http-equiv="refresh" content="3">`, нет `<script`.
- [ ] **Step 2:** Тесты падают.
- [ ] **Step 3:** Реализация по демо (CSS из демо, классы статусов, кольца 76/52/42). Цвет фона блока — инлайн-стиль или CSS-классы, сгенерированные из `BG`/`BG_CHILDREN`.
- [ ] **Step 4:** `npx vitest run src/claude-wt` зелёные, в том числе старые тесты доски.
- [ ] **Step 5:** Коммит `feat(dashboard): HTML дерева сессий`.

### Task 3: маршрут и подключение

**Files:**
- Create: `src/claude-wt/dashboard/index.js` — `createDashboard({ winMan, log, host = os.hostname() }) -> { html(): string }`: `winMan.claudeWtSessions({ openOnly: true })` -> `buildTree` -> `dashboardHtml`; `ok: false` или исключение -> `dashboardHtml([], { error })`.
- Modify: `src/http-server.js` — параметр `dashboard = null` у `startHttpServer`; в блоке `GET` перед 405: `cleanPath(req.url) === '/claude-wt/dashboard'` -> 200 с заголовками из Global Constraints; без `dashboard` -> 404.
- Modify: `src/mqtt/service.js` — `createDashboard({ winMan, log })` всегда (от блока `streamdock` не зависит), передать в `startHttpServer`.
- Modify: `docs/TODO.md` — отметить задачу про HTTP-дашборд `[x]`.
- Modify: `AGENTS.md` (и README, если там перечислены маршруты 9722) — одна-две строки про маршрут.
- Test: `src/http-server.test.js`, `src/claude-wt/dashboard/index.test.js`

- [ ] **Step 1: Тесты** в стиле `http-server.test.js` (сервер на `port: 0`): 200, `text/html; charset=utf-8`, `no-store`, meta refresh; `?x=1` в пути тоже отвечает; без `dashboard` — 404; POST на путь — как раньше. `createDashboard` с фейковым `winMan`: `ok: false` и `throw` дают страницу с причиной.
- [ ] **Step 2:** Тесты падают.
- [ ] **Step 3:** Реализация.
- [ ] **Step 4:** `npx vitest run` целиком — зелёный.
- [ ] **Step 5:** Ручная проверка: поднять `startHttpServer` с `createDashboard` на фейковом `winMan` (скрипт в scratchpad, дерево из демо), `curl` — HTML ожидаемый; скриншот в браузере по желанию.
- [ ] **Step 6:** Коммит `feat(dashboard): GET /claude-wt/dashboard`, пуш, PR в master. Мерж и деплой — не делать.
