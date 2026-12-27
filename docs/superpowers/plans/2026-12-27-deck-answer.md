# Answer on the deck Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** клавиши доски зависят от активного окна: в Answer - варианты, действия и сессии Answer, в остальных окнах - прежний ряд плюс «список» и «Answer с числом».

**Architecture:** страница Answer сообщает менеджеру свой вид (`POST /claude-wt/answer-window`), менеджер рисует клавиши, пока активно окно из этого вида. Нажатие уходит в пикер через именованный канал `view_pipe.rs` и исполняется той же дорогой, что клавиша или клик. Две новые клавиши - `claude-wt.answer` с `key` 6 и 7.

**Tech Stack:** ccfzf-picker (Tauri 2, Rust + JS, `node --test`), windows11-manager (Node ESM, vitest), streamdock-http-button (`opendeck/`, ESM).

**Spec:** `Notes/claude-wt/Доска OpenDeck и Answer - дизайн.md` (вольт home). Макеты: `~/tmp/claude/opendeck-answer/boards-v2.png`, исходник `mock2.mjs` там же: оттуда брать пути иконок, размеры, цвета.

## Global Constraints

- Тексты вопросов, ответов и комментариев в `answer-window` и в канал не передаются, в журнал не пишутся.
- `answer-window` - только с loopback (`isLocalRequest`).
- Старый пикер, старый менеджер, старый плагин: доска работает как до правки, ошибок человеку нет.
- Удержание - 500 мс, как сейчас; плагин шлёт `hold=1`, смысл решает менеджер.
- Удержание варианта в терминале остаётся диктовкой.
- Видимое человеку в пикере - английское; на клавишах доски - `show`, `snooze`, `status`.
- Плагин считает клавишу пустой, если в SVG нет `<text`. Клавиша-иконка обязана нести невидимый `<text fill="none">`.
- Клавиши 3-1, 3-2 и колонку лимитов не трогать.

## Review Focus

- Пикер перезапустился, `seq` начался заново: нажатие по старому кадру отбрасывается (`boot`), новый вид принимается (задача 2).
- Менеджер перезапустился при открытом Answer: вид приходит снова не позже 5 с (задача 1).
- Пикер убит при открытом Answer: `hwnd` не активен, доска вернулась к прежнему ряду (задача 2).
- Удержание варианта, когда остальные вопросы уже отвечены: комментарий открыт, ответ не отправлен (задача 1).
- Нажатие `q` по кадру, пока Answer уже перешёл на другую сессию: отброшено, чужая сессия не отмечена (задачи 1 и 2).

## Контракт

`POST /claude-wt/answer-window`, тело до 4 КБ, ответ 204; кривое тело - 400:

```
{ hwnd: int, boot: string, seq: int, id: string|null,      // id null - Answer закрыт
  view: 'choices'|'dialog'|'none', letters: string[],        // варианты текущего вопроса; у dialog - '1','2'…
  n: int|null, ready: bool, last: string|null,              // всё отвечено; буква последнего выбора
  field: ''|'text'|'menu' }                                 // открыто поле ввода или экран (snooze, status)
```

`review` и `readOnly` сообщаются как `none`. Канал `\\.\pipe\ccfzf-picker-view-<session>`, одно сообщение JSON, ответ `1`/`0`; сообщение не с `{` - прежний путь `--view`:

```
{ "deck": { "boot": "...", "seq": 7, "do": "pick", "arg": "b" } }
{ "open": "answers", "id": "<sessionId>" }    // без id - как Alt+Win+F10
{ "open": "list" }                            // как хоткей пикера, повтор закрывает
```

`do`: `pick`, `comment` (выбрать и открыть комментарий), `option` (диалог), `enter`, `esc`, `seen`, `end`, `next`, `prev`, `open`, `snooze`, `status`.

---

### Task 0: Проба переднего плана на minipc (picker)

- [ ] Временной правкой научить канал сообщению `{"open":"answers"}`, послать его из node на стенде, пока активен терминал: Answer должен стать передним и принимать клавиши.
- [ ] Не вышло - менеджер вместо `open` жмёт хоткей пикера через `win-input.js`; `id` тогда передаётся каналом следом. Итог пробы - head одной строкой.

### Task 1: Пикер - вид Answer и действия с доски

**Files:** Create `frontend-src/deck.js`, `test/deck.test.js`, `test/deck-page.test.js`. Modify `sessions.html`, `src-tauri/src/{view_pipe,manager_answers,main}.rs`, `docs/rules/answers-mode.md`, `docs/interface.md`.

**Interfaces - Produces:**
- `Deck.viewOf(state, { field, notes }) -> { id, view, letters, n, ready, last, field }`, чистая.
- `Deck.step(state, { do, arg }, notes) -> out` той же формы, что `onKey`, плюс `own: n` у `comment`. `pick` идёт через `onClick` (буквы `q w e s r` выбираются), прочее - через `onKey`.
- Rust: команда `answer_window(view)` дописывает `hwnd`, шлёт POST на `127.0.0.1:<порт>`, помнит последние `boot`, `seq`; событие `deck-do {do, arg}` странице. Несовпадение `boot`/`seq` - ответ `0`, события нет.

- [ ] Тесты `viewOf`: два вопроса, отвечен первый → `n` второго и его буквы; всё отвечено → `ready: true`, `last: 'b'`; `readOnly` и `review` → `view: 'none'`; диалог → `letters: ['1','2','3']`; поле → `field: 'text'`.
- [ ] Тесты `step`: `pick q` выбирает вариант `q`, а не «просмотрено»; `comment b` → `picks` с `b`, `own` - номер этого вопроса, а не следующего, `send` отсутствует и при всех отвеченных; `seen` → `{seen: id, go: 'next'}`; `end` у работающей → подсказка `busy`.
- [ ] Тест страницы: вид уходит при смене и раз в 5 с (такт `quietBeat`), `seq` растёт только при смене; закрытие шлёт `id: null`; `comment` открывает `openOwn`; `deck-do` проходит при открытом поле только для `enter`, `esc`, `next`, `prev`.
- [ ] Rust-тесты: разбор сообщения канала (путь, `deck`, `open`, мусор → `0`), устаревший `seq` и чужой `boot` → `0`.
- [ ] 404 менеджера и отсутствие трекера молчат. На маке и телефоне вид не шлётся.
- [ ] Реализация, `npm test`, cargo через `rust-popstas-pc`, коммит.

### Task 2: Менеджер - контекст Answer

**Files:** Create `src/claude-wt/dock/answer-window.js`, `answer-window.test.js`, `picker-pipe.js`, `picker-pipe.test.js`, `docs/adr/0007-deck-answer-window.md`. Modify `src/http-server.js`, `src/mqtt/service.js`, `src/claude-wt/dock/{answers,slots,render-answers,render}.js`, `src/commands/build.js`, `docs/rules/dock-answers.md`, `src/claude-wt/dock/AGENTS.md`.

**Interfaces - Produces:**
- `createAnswerWindow({ winMan, onChange }) -> { accept(body) -> bool, active() -> view|null }`; `active()` - вид, если `getActiveWindowId() === hwnd` и `id` не null.
- `createPickerPipe({ connect }) -> { send(message) -> Promise<{ok, reason?}> }`, срок 1,5 с.
- `answerRow(view) -> action[5]`, `tailRow(view, unread) -> action[2]`; действие `{ kind: 'deck', icon?, holdIcon?, label?, do, arg?, hold?: {do, arg?} }`.
- Кадр `/claude-wt/answers` отдаёт `keys` 1-7; нажатие 6 и 7 - тем же `press`.

- [ ] Тесты `answerRow` по таблице дизайна: `choices` → `1a 1b 1c`, удержание `comment`; `ready` при `last: 'b'` → Enter на клавише 2, прочие пусты; `field: 'text'` → Enter и Esc; `field: 'menu'` → только Esc; `none` → seen/end, next/prev, open, snooze, status; `dialog` → цифры, удержание равно нажатию.
- [ ] Тесты `tailRow`: вне Answer → список и Answer с числом; 0 → круга нет; 12 → в круге `12`, больше 99 → `99`; в Answer → seen/end и next/prev; при `field: 'text'` клавиша 6 пустая.
- [ ] Число - как у значка трея: то же правило, что `tray_unread.rs`, по `sessionAnswers.waiting()` без новых чтений сети.
- [ ] Нажатие несёт `boot` и `seq` нарисованного вида; `409` по версии - как сейчас; ответ канала `0` → `refused`, новый кадр. Действия мимо очереди печати.
- [ ] «…» в Answer: `choices`, `dialog`, `ready` → ряд действий (как у `none`), повтор возвращает; `none` → обычное меню сессии из вида. Клавиши 6 и 7 работают и при открытом меню.
- [ ] Слоты: активен Answer → у сессии вида белая рамка 6px, нажатие шлёт `{open:'answers', id}`; иначе как раньше. Рамка входит в версию кадра.
- [ ] `POST answer-window` будит оба долгих опроса (`answersWait`, `slotsWait`).
- [ ] Тест: вида нет ни разу → кадр клавиш 1-5 побайтно прежний (защита старого пикера).
- [ ] ADR 0007 (текст в задании), `npm test`, коммит.

### Task 3: Меню «ещё» - `show`

**Files:** Modify `src/claude-wt/dock/{menu,answers,render-answers}.js` и их тесты.

- [ ] Первая клавиша меню - `show`: поднять окно сессии меню тем же `focus`, что «Ждёт меня». Удержание - прежний `terminal` (мелкая иконка терминала в углу).
- [ ] Окна у сессии нет → клавиша остаётся `terminal`, как раньше. `pressMenu` получает `hold`.

### Task 4: Плагин и профиль

**Files:** Modify `streamdock-http-button/opendeck/lib/claude-wt/settings.mjs` (`ANSWER_KEYS` 1-7, обязательны 1-4), `claude-answer-pi.*`, тесты, `ids.mjs` (версия), `docs/rules/opendeck-claude-wt.md`.

- [ ] Тест: кадр без ключей 6 и 7 → клавиши пустые, ошибок нет; `key: 7` из настроек не превращается в 1.
- [ ] Профиль на nb: позиции 15 и 16 заменить на `claude-wt.answer` `key` 6 и 7 разовым скриптом по порядку скилла `opendock` (`~/projects/text/obsidian/home/skills/opendock/SKILL.md`): картинки заранее, остановка, бэкап `.bak-2026-12-27-answer`, правка, запуск. Плагин выкатить раньше профиля.

### Task 5 (этап 2, после живой проверки 1-4): сессия открывает Answer

- [ ] Ключ `streamdock.slotOpens: 'window' | 'answer'`, умолчание и любое чужое значение - `window`; выпадашка в окне настроек windows11-manager рядом с настройками Claude.
- [ ] `answer`: нажатие слота из любого окна шлёт `{open:'answers', id}`; канал не ответил → поднять окно, как раньше. Удержание в обоих режимах - меню.

## Живая проверка (nb, `press.sh`, `keys.py`, `snapshot.py` из скилла opendock)

1. Терминал: ряд прежний, список и Answer открываются с доски, число равно трею.
2. Answer с двумя вопросами: `1a`, `2b`, Enter - ответ дошёл до тестовой сессии.
3. Удержание варианта: выбран, открыт комментарий, ничего не отправлено; Enter сохраняет, Esc отменяет.
4. Без вопросов: `q`, следующая, предыдущая, show, snooze, status. `w` - только на тестовой сессии.
5. Клик по другой сессии переключает Answer, рамка переезжает.
6. Удержание сессии: меню, `show` поднимает окно.
7. Этап 2: `slotOpens: answer` и обратно.
