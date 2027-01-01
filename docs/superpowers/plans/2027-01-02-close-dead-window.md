# Close window у разорванной сессии Implementation Plan

> **For agentic workers:** задачи независимы (три репо), каждую делает своя сессия по своему заданию. Steps use checkbox (`- [ ]`) syntax.

**Goal:** разорванную строку (`lost`) можно убрать из пикера, не поднимая сессию.

**Architecture:** менеджер получает команду закрытия мёртвого окна по id (готовая `closeDeadWindow`, без resume), пикер - пункт `Close window` рядом с `Reopen session`, ccfzf перестаёт отдавать пустой транскрипт без окна и процесса.

**Tech Stack:** Node (vitest), Tauri 2 (Rust), Python внутри `ccfzf`.

**Spec:** нота head `picker - разорванная сессия после выключения pc-virt - head.md`, «Дизайн починки», вариант a (ок Стаса 02.01.2027).

## Global Constraints

- Не цель: Reopen, ssh-reconnect, автоматическое закрытие окон, восстановление транскриптов, мак.
- Закрывается только `lost` по свежему дампу; живой ssh окно сохраняет.
- Порядок мержа и выкатки: ccfzf и менеджер раньше пикера.
- Оценка ~150 строк кода, тесты сверх.

## Контракт команды

- `POST /claude-wt/close-window`, команда `claude-session-close-window`, тело `{"id": "<sessionId>"}`.
- 200 `{"action":"closed"}`.
- Отказ - `{"error":"close-window: <причина>"}`: 400 нет id; 409 строка не `lost`, местная сессия или сессия сейчас открывается; 500 окно не закрылось (причина `closeDeadWindow`).
- Менеджер прежней версии отвечает 404.

## Review Focus

- Пустой транскрипт: `title` в строке дампа пуст - имя окна берётся из слота, окно всё равно закрывается (задача 1).
- Внутри окна живой `ssh` - 500 с причиной, пикер её показывает (задачи 1, 2).
- Строка перестала быть `lost` между открытием меню и нажатием - 409, окно цело (задача 1).
- Менеджер старой версии (404) и таймаут - ошибка видна в пикере (задача 2).
- Сессия только стартует: 0 байт, но есть процесс или окно - строка остаётся (задача 3).

### Task 1: windows11-manager - команда закрытия

**Files:** `src/commands/claude-commands.js`, `src/commands/build.js`, `src/http-server.js`, `docs/rules/reopen.md`; тесты рядом с ними.

**Produces:** контракт выше.

- [ ] Тесты: `lost` → `closeDeadWindow({id, title})`, `resumeClaudeSession` не зван, `{action:'closed'}`; пустой `title` дампа → имя из слота; не `lost` / местная / открывается → 409; `closed:false` → 500 с причиной; без id → 400; маршрут есть в `ROUTES`.
- [ ] Реализация по образцу `reopenLost`, без resume.
- [ ] `docs/rules/reopen.md`, коммит, PR.

### Task 2: ccfzf-picker - пункт `Close window`

**Files:** `frontend-src/session-actions.js`, `sessions.html`, `frontend-src/features.js`, `src-tauri/src/manager_http.rs`, `src-tauri/src/main.rs`, README, `docs/`.

**Consumes:** контракт выше. **Produces:** действие `{id:'close-window', label:'Close window'}`, Tauri-команда `close_window(id, http)`.

- [ ] Тесты: пункт у `lost` сразу после `reopen`, когда менеджер машины окна умеет (`http` есть, `openSession !== false`); нет у не-`lost`, у мака, без адреса; Rust - маршрут и тело.
- [ ] Реализация; успех `Closed <имя>` + `poll_now`, отказ `Could not close <имя>: <причина>`; таймаут этого маршрута 15 с.
- [ ] Доки, коммит, PR.

### Task 3: ccfzf - пустой транскрипт

**Files:** `ccfzf`, тесты, `docs/`.

- [ ] Тесты: 0 байт без окна и процесса нет ни в `--state`, ни в дампе; с окном или процессом - есть.
- [ ] Реализация в обоих режимах, без лишнего `stat` на файл.
- [ ] Коммит, PR.

### Task 4: Выкатка и проверка (coord)

- [ ] Стенд `claude-wt deploy claim --stand`, настоящая разорванная строка (сессия открыта, агент убит): пункт виден, окно закрыто, строка ушла.
- [ ] Приёмка, отчёт head; мерж и выкатка - по команде head.
