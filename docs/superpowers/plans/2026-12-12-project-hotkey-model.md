# Shift + клавиша проекта с другой моделью - план

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** `Ctrl+Shift+F11` и `Ctrl+Shift+F12` открывают новые сессии home и ExpertizeMe с `--model sonnet`.

**Architecture:** Пикер по ключу `projectHotkeyShiftModel` вешает к каждой проектной клавише пару с Shift и шлёт менеджеру `terminal-new` с полем `model`. Менеджер проверяет модель и выводит команду из `launchNew`. Без менеджера модель едет на страницу пикера, и та дописывает `--model` сама.

**Tech Stack:** Node (vitest) в windows11-manager; Rust (Tauri 2, `cargo test`) и JS (`node --test`) в ccfzf-picker. Новых зависимостей нет.

**Spec:** `docs/superpowers/specs/2026-12-12-project-hotkey-model-design.md` (windows11-manager)

## Global Constraints

- Образец модели одинаков в обоих репо: `^[A-Za-z0-9][A-Za-z0-9._-]*$`.
- Ключ конфига пикера: `projectHotkeyShiftModel`, строка; нет ключа или пусто - пары с Shift нет.
- Поле просьбы: `model`, только у действия `terminal-new`; без модели ключа в теле нет.
- Живой конфиг менеджера на nb не меняется.
- `;` в удалённой команде не ставить.
- Прежние тела просьб, команды и кэш `hotkeys.json` без модели остаются знак в знак прежними.
- ccfzf-picker: видимое человеку - по-английски, комментарии и названия тестов - по-русски.
- Ветка в обоих репо: `feat/project-hotkey-model`.

## Review Focus

- Модель с символами шелла в теле http (`sonnet; rm`, `$(x)`, `a'b`) - отказ 400, окна нет (Task 1).
- `launchNew` без `$SHELL -ic '… claude …'` - отказ вслух, а не сессия на модели по умолчанию (Task 1).
- Проектная клавиша, в которой уже есть Shift, - пары нет, основная клавиша работает (Task 2).
- Пара с Shift занята другой программой - в статуслайне названа она, а основная клавиша в списке проектов не перечёркнута (Task 2).
- `Ctrl+F12` и сразу `Ctrl+Shift+F12` - открываются обе сессии: ограничитель в 1 с у них раздельный (Task 2).

---

### Task 1: менеджер принимает `model` (windows11-manager)

**Files:**
- Modify: `src/claude-wt/project-helpers.js` (рядом с `promptLaunch`, экспорт внизу)
- Modify: `src/claude-wt/project.js` (`openClaudeProject`)
- Modify: `src/commands/claude-commands.js` (`openProject`, ветка `terminal-new`)
- Test: `src/claude-wt/model-launch.test.js` (новый), `src/commands/claude-commands.test.js`

**Interfaces:**
- Produces: `modelFromRequest(raw) -> { model: string } | { error: string }`; `undefined` и `''` дают `{ model: '' }`.
- Produces: `modelLaunch(cfg, model) -> { args, command? } | null`.
- Produces: `openClaudeProject({ …, model = '' })`; тело `claude-session-open` `{action:'terminal-new', cwd, name, model?}`.

- [ ] **Step 1: Падающие тесты помощников** в `src/claude-wt/model-launch.test.js`; `LIVE_REMOTE` и `LIVE` взять как в `prompt-launch.test.js`.

```js
it('модель проходит только по образцу', () => {
  expect(modelFromRequest(undefined)).toEqual({ model: '' });
  expect(modelFromRequest('')).toEqual({ model: '' });
  expect(modelFromRequest('sonnet')).toEqual({ model: 'sonnet' });
  expect(modelFromRequest('claude-sonnet-5-5')).toEqual({ model: 'claude-sonnet-5-5' });
  for (const bad of ['sonnet; rm', '$(x)', "a'b", '--resume', 'a b', 'sonnet[1m]', 'a\nb', 7, {}]) {
    expect(modelFromRequest(bad).error).toMatch(/model/);
  }
});
it('--model встаёт внутрь скрипта живого launchNew', () => {
  const derived = modelLaunch({ launchNew: LIVE }, 'sonnet');
  expect(derived.args[4]).toContain(`--session-id "$3" --model sonnet' claude-wt '{cwd}'`);
  expect(LIVE.args[4]).toBe(LIVE_REMOTE);
});
it('launchNew без скрипта с claude - null', () => {
  expect(modelLaunch({ launchNew: { args: ['ssh', 'h', `cd '{cwd}' && exec claude -n '{name}'`] } }, 'sonnet')).toBeNull();
  expect(modelLaunch({}, 'sonnet')).toBeNull();
});
```

- [ ] **Step 2:** `npx vitest run src/claude-wt/model-launch.test.js` - FAIL, экспорта нет.
- [ ] **Step 3: Написать `modelFromRequest` и `modelLaunch`.** `modelLaunch` идёт через `deriveLaunch` с `ownKey = null` (своего блока в конфиге у модели нет), регулярка скрипта общая с `promptLaunch` - вынести в константу.
- [ ] **Step 4: Падающие тесты команды** в `claude-commands.test.js`, рядом с тестами `terminal-prompt`.

```js
it('terminal-new везёт модель', async () => {
  const d = deps();
  await claudeCommands(d)['claude-session-open']({ action: 'terminal-new', cwd: '/p/site', name: 'site-2', model: 'sonnet' });
  expect(d.winMan.openClaudeProject).toHaveBeenCalledWith({ cwd: '/p/site', name: 'site-2', reuseOpen: false, model: 'sonnet' });
});
it('terminal-new с кривой моделью - отказ вслух, окна нет', async () => {
  const d = deps();
  const res = await claudeCommands(d)['claude-session-open']({ action: 'terminal-new', cwd: '/p/site', model: 'sonnet; rm' });
  expect(res.httpStatus).toBe(400);
  expect(d.winMan.openClaudeProject).not.toHaveBeenCalled();
  expect(d.notify).toHaveBeenCalled();
});
```

- [ ] **Step 5: Провести `model`** через `claude-session-open` → `openProject` → `openClaudeProject`. Пустой модели в `opts` нет (правило пустых ключей). В `openClaudeProject`: есть `model` - шаблон `modelLaunch(cfg, model)`; `null` - `{ ok: false, reason }`, в `reason` названы `claudeWt.launchNew` и model. `promptB64` вместе с `model` не приходит: промпт главнее, отдельной ветки не делать.
- [ ] **Step 6: Тест `openClaudeProject`** в `src/claude-wt/project.test.js` по образцу соседних (подставные `spawnProcess` и `cfg`): с `model: 'sonnet'` в argv есть `--model sonnet`; с `launchNew` старой формы - `ok: false`, `spawnProcess` не вызван.
- [ ] **Step 7:** `npm test` и `npx eslint src/` - зелёные (15 тестов `bell-lua` пропускаются, это норма).
- [ ] **Step 8:** абзац о поле `model` в `src/claude-wt/AGENTS.md` (кто шлёт, образец, откуда команда, почему отказ 400). Commit: `feat(claude-wt): модель новой сессии в просьбе terminal-new`.

### Task 2: пикер вешает пару с Shift (ccfzf-picker, Rust)

**Files:**
- Modify: `src-tauri/src/project_hotkeys.rs`, `src-tauri/src/mqtt.rs` (`open_new`, `open_new_payload`), `src-tauri/src/manager_http.rs` (`open_new`), `src-tauri/src/main.rs` (вызовы `open_new`)
- Modify: `frontend-src/project-list.js` (`markHotkeysTaken`), `config.example.yml`, `docs/rules/hotkeys-and-tray.md`
- Test: модули тестов тех же файлов Rust, `test/project-list.test.js`

**Interfaces:**
- Consumes: тело `{action:'terminal-new', cwd, name, model?}` из Task 1.
- Produces: `Project` получает поле `model: String` (пусто - модель по умолчанию).
- Produces: `fn shift_model(config: &Value) -> String`; `fn with_shift_pairs(wanted: &[Project], model: &str) -> Vec<Project>`; `pub fn press(app, cwd: &str, model: &str)`; `take_press(reg, cwd, model, now)`.
- Produces: `open_new(…, cwd, name, model: &str, place)` в обоих транспортах и `open_new_payload(cwd, name, model, place)`.
- Produces: событие `project-hotkey` `{cwd, action, model?}` для Task 3.

- [ ] **Step 1: Падающие тесты.**

```rust
// shift_model
assert_eq!(shift_model(&json!({})), "");
assert_eq!(shift_model(&json!({"projectHotkeyShiftModel": " sonnet "})), "sonnet");
assert_eq!(shift_model(&json!({"projectHotkeyShiftModel": "sonnet; rm"})), "");
assert_eq!(shift_model(&json!({"projectHotkeyShiftModel": "--resume"})), "");
// with_shift_pairs: пары стоят после всех основных, у клавиши с Shift и у неразобранной пары нет
let base = [p("/a", "Ctrl+F11"), p("/b", "Ctrl+Shift+F9"), p("/c", "мусор")];
let all = with_shift_pairs(&base, "sonnet");
assert_eq!(all.len(), 4);
assert_eq!((all[3].cwd.as_str(), all[3].hotkey.as_str(), all[3].model.as_str()), ("/a", "Shift+Ctrl+F11", "sonnet"));
assert_eq!(with_shift_pairs(&base, ""), base.to_vec());
// основная клавиша другого проекта главнее пары
let (ok, taken) = plan(&with_shift_pairs(&[p("/a", "Ctrl+F11"), p("/b", "Ctrl+Shift+F11")], "sonnet"), None);
assert_eq!(ok.len(), 2);
assert_eq!((taken.len(), taken[0].cwd.as_str(), taken[0].reason), (1, "/a", TakenReason::Duplicate));
// take_press: модель - часть ключа
assert!(take_press(&reg, "/p/one", "", now));
assert!(take_press(&reg, "/p/one", "sonnet", now));
assert!(!take_press(&reg, "/p/one", "sonnet", now));
// open_new_payload
assert!(!open_new_payload("/p", "s-2", "", NOWHERE).contains("model"));
assert!(open_new_payload("/p", "s-2", "sonnet", NOWHERE).contains(r#""model":"sonnet""#));
```

- [ ] **Step 2:** `cd src-tauri && cargo test` - FAIL, имён нет.
- [ ] **Step 3: Реализовать.** `with_shift_pairs` зовётся в `apply_once` только перед `plan`; `fingerprint`, `wanted` и `to_cache` считаются по прежнему списку без пар. Есть ли Shift в клавише, спрашивать у разобранного `Shortcut` (`mods`), а не у строки. Негодная модель в конфиге - строка в журнал и пустая строка.
- [ ] **Step 4: Нажатие.** `press` с непустой моделью всегда берёт действие `new`, мимо `projectHotkeyAction`. В событие `project-hotkey` ключ `model` кладётся только непустым. Имя посчитать не удалось (путь с `;`) - с моделью не откатываться к подъёму окна: строка в журнал и выход.
- [ ] **Step 5: Пометка занятой клавиши.** `markHotkeysTaken` помечает строку, только если совпали и `cwd`, и `hotkey` строки. Тест в `test/project-list.test.js`: отказ `{cwd:'/p/one', hotkey:'Shift+Ctrl+F11', reason:'system'}` не помечает строку `/p/one` с клавишей `Ctrl+F11`, а `hotkeysTakenMessage` его называет. Записи без `hotkey` помечают строку по `cwd`, как раньше.
- [ ] **Step 6:** `npm test`, `cargo test`, `cargo clippy -- -D warnings` - зелёные. Предупреждения cargo смотреть через `rtk proxy cargo …`.
- [ ] **Step 7:** ключ `projectHotkeyShiftModel` закомментированным примером в `config.example.yml` рядом с `projectHotkeyAction`, правило в `docs/rules/hotkeys-and-tray.md`. Commit: `feat(hotkeys): Shift + клавиша проекта открывает сессию с другой моделью`.

### Task 3: запасная дорога страницы (ccfzf-picker, JS)

**Files:**
- Modify: `frontend-src/project-list.js` (`projectHotkeyTarget`), `frontend-src/open-strategy.js` (`newSessionCommand`), `sessions.html` (`openProjectHotkey`, `openProjectHere`, `newSession`)
- Test: `test/project-list.test.js`, `test/open-strategy.test.js`, `test/project-open-here.test.js`

**Interfaces:**
- Consumes: событие `{cwd, action, model?}` из Task 2.
- Produces: `projectHotkeyTarget(...) -> {cwd, action, source, model}`; `newSessionCommand(cwd, taken, prompt, model)`; `openProjectHere(cwd, source, action, model)`; `newSession(cwd, source, prompt, model)`.

- [ ] **Step 1: Падающие тесты.**

```js
assert.match(newSessionCommand('/p/api', [], '', 'sonnet'), /claude -n '\\''api'\\'' --model '\\''sonnet'\\''/);
assert.strictEqual(newSessionCommand('/p/api', [], '', ''), newSessionCommand('/p/api', []));
assert.strictEqual(projectHotkeyTarget({ cwd: '/p/api', action: 'new', model: 'sonnet' }, []).model, 'sonnet');
assert.strictEqual(projectHotkeyTarget('/p/api', []).model, '');
```

В `test/project-open-here.test.js`: `openProjectHotkey({cwd, action:'new', model:'sonnet'})` доходит до `newSession` с моделью `sonnet`. Сторож `test/project-list.test.js` со строкой `openProjectHere\(target\.cwd, target\.source, target\.action\)` поправить под четвёртый аргумент.

- [ ] **Step 2:** `npm test` - FAIL на новых проверках.
- [ ] **Step 3: Реализовать.** Модель в команду - через `q()`, до хвоста с промптом. Enter на строке проекта модель не передаёт.
- [ ] **Step 4:** `npm test` - зелёный. Commit: `feat(hotkeys): модель проектной клавиши доезжает и без менеджера`.

### Task 4: выкатка и живая проверка (после ока Стаса)

- [ ] **Step 1:** windows11-manager на nb: `BRANCH=feat/project-hotkey-model ./data/scripts/deploy-pc.sh --no-build`. Проверка: `POST /claude-wt/session-open` с `{"action":"terminal-new","cwd":"/home/popstas/projects/text/obsidian/home","model":"a b"}` отвечает 400 и называет model; окно не открывается.
- [ ] **Step 2:** ccfzf-picker: `BRANCH=feat/project-hotkey-model` для `deploy-win.sh` и `deploy-mac.sh`, параллельно. На маке ключа в конфиге нет, поведение там прежнее.
- [ ] **Step 3:** в конфиг пикера на nb добавить `projectHotkeyShiftModel: sonnet` (бэкап `.bak-2026-12-12` рядом, UTF-8 без BOM), перезапустить пикер. В журнале пикера нет `cannot register hotkey` про `Shift+Ctrl+F10`, `F11`, `F12`.
- [ ] **Step 4:** клавиши нажимает Стас (синтетический ввод на nb запрещён): `Ctrl+Shift+F11`, `Ctrl+Shift+F12`, потом `Ctrl+F12`. У первых двух в argv процесса `claude` на pc-virt есть `--model sonnet`, у третьего `--model` нет.
- [ ] **Step 5:** мерж обоих PR, цели на nb и маке обратно на `master`, проверка `claude-wt deploy status`.
