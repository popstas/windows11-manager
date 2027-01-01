/** Pure helpers for opening a Claude project by cwd. No I/O beyond the injectable `exists`. */

import { existsSync } from 'fs';
import { fileURLToPath } from 'url';
import { applyWtProfile } from './wt-profile-helpers.js';
import { encodeArgv } from './reconnect-helpers.js';
import { vendorOf } from './vendors.js';

const WRAPPER_EXE = fileURLToPath(new URL('../../data/bin/ssh-reconnect.exe', import.meta.url));
const WRAPPER_JS = fileURLToPath(new URL('./ssh-reconnect.js', import.meta.url));

/**
 * Обёртка переподключения: `ssh-reconnect.exe` (крейт `ssh-reconnect/`, копию
 * в `data/bin/` кладёт выкатка), а без него `ssh-reconnect.js` тем же node,
 * что собирает команду, — PATH окна терминала тогда ни при чём. Спрашивается
 * на каждый запуск окна: exe мог исчезнуть после старта службы.
 */
function reconnectWrapper(exists = existsSync) {
  return exists(WRAPPER_EXE) ? [WRAPPER_EXE] : [process.execPath, WRAPPER_JS];
}

/** Last path segment of a Linux cwd; used as `claude -n` display name. */
function basenameOfCwd(cwd) {
  if (typeof cwd !== 'string' || !cwd) return '';
  const parts = cwd.replace(/\/+$/, '').split('/').filter(Boolean);
  return parts[parts.length - 1] || '';
}

/**
 * Имя новой сессии: чьё главнее — каталога или просьбы.
 *
 * По умолчанию каталог: так называет сессию ccfzf (`claude -n <basename>`), и
 * по этому же имени `openClaudeProject` ищет уже открытое окно по заголовку —
 * присланное имя перебило бы поиск и открыло второй терминал.
 *
 * У просьбы «заведи ещё одну» (`reuseOpen: false`) поиска нет вовсе, а
 * basename каталога занят той сессией, рядом с которой просят открыть новую.
 * Уникальное имя считает пикер по списку занятых (`uniqueSessionName`) — здесь
 * такого списка нет, — поэтому там главнее оно.
 */
function sessionNameFor({ cwd, name, reuseOpen = true } = {}) {
  const base = basenameOfCwd(cwd);
  const asked = typeof name === 'string' ? name.trim() : '';
  return reuseOpen ? (base || asked) : (asked || base);
}

/**
 * Among open sessions whose cwd matches exactly, pick the one the user looked
 * at most recently (`focusedAt`), falling back to `lastActivity`.
 */
function pickOpenProjectSession(sessions, cwd) {
  if (typeof cwd !== 'string' || !cwd) return null;
  const open = (sessions ?? []).filter(s => s.open && s.cwd === cwd);
  if (!open.length) return null;
  return [...open].sort((a, b) => {
    const byFocus = (b.focusedAt ?? 0) - (a.focusedAt ?? 0);
    if (byFocus) return byFocus;
    return (b.lastActivity ?? 0) - (a.lastActivity ?? 0);
  })[0];
}

/** Escape a value for embedding inside a bash single-quoted string. */
function escapeForSingleQuoted(value) {
  return String(value).replace(/'/g, `'\\''`);
}

/**
 * Тип проекта (`work`, `home`, свой): строка, обрезанная, в нижнем регистре;
 * пусто — типа нет. Один разбор на все звенья — запись проекта, файл трекера,
 * форму трея и команду `claude-project-type`: иначе ` Work ` из конфига в одном
 * месте было бы `work`, а в другом — новым, третьим типом.
 */
function normalizeProjectType(value) {
  return typeof value === 'string' ? value.trim().toLowerCase() : '';
}

/**
 * Правила значков окон по заголовку `{match, icon}` — проектные
 * (`projects[].badges`) и общие (`windowIcons.badges`), src/claude-wt/window-icons-helpers.js.
 * Порядок значим. Регэксп не обрезается — пробел в нём часть образца — и
 * здесь не проверяется: логгера у разбора нет, кривой называет служба.
 * Не список — пустой список.
 */
function normalizeBadges(raw) {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter(b => b && typeof b.match === 'string' && b.match.trim() && typeof b.icon === 'string' && b.icon.trim())
    .map(b => ({ match: b.match, icon: b.icon.trim() }));
}

/**
 * Значки окон по вендору агента (`windowIcons.vendorBadges`, решение head
 * 03.12): `{codex: 'C:\\images\\ico\\chatgpt.ico'}`. Остаются только
 * непустые строки; не объект — пусто. Путей в коде нет: ключа нет — значка нет.
 */
function normalizeVendorBadges(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out = {};
  for (const [vendor, icon] of Object.entries(raw)) {
    if (typeof icon === 'string' && icon.trim()) out[vendor] = icon.trim();
  }
  return out;
}

// Управляющие символы (C0 и DEL). Текст команды вставляется в поле ввода
// Claude Code: `\r` или `\x1b[201~` (конец вставки) внутри отправили бы ввод.
const hasControlChar = (value) => [...value].some((ch) => ch.charCodeAt(0) < 0x20 || ch.charCodeAt(0) === 0x7f);

const commandField = (value) => (
  typeof value === 'string' && value.trim() && !hasControlChar(value) ? value.trim() : '');

// Фаза сессии, в которой команда видна (решение Стаса 03.12): `start` — сессия
// чистая (ни одного хода человека после старта, `/clear` или compact; поле
// `fresh` хука), `done` — ходы были, работа сделана. `always` — в обеих, как
// элемент без поля `when` до этого правила.
const COMMAND_PHASES = ['start', 'done', 'always'];

// Правила, которые действуют и без полей в конфиге, по тексту команды: так их
// получают и выученные скиллы (`dock-skills.json`), и элементы живого конфига,
// написанные до правила. Явное поле элемента главнее.
// - `/compact` — только при заполненном контексте, порог Стаса 15%.
// - `/sess2task` — прячется, если задача у сессии уже есть.
const COMPACT_MIN_CONTEXT = 15;
const commandHead = (text) => String(text).split(/\s/, 1)[0];
const implicitMinContext = (text) => (commandHead(text) === '/compact' ? COMPACT_MIN_CONTEXT : 0);
const implicitHideWithTask = (text) => commandHead(text) === '/sess2task';

/**
 * Команды на клавишах ответов доски StreamDock (`claudeWt.dockCommands`,
 * `projects[].commands`, решение Стаса 03.12): `[{label, text, when?,
 * minContext?, hideWithTask?}]`. Элемент без надписи или текста, не объект и
 * с управляющими символами отбрасывается; с незнакомым `when` — тоже: опечатка
 * должна быть видна пропавшей клавишей, а не командой во всех фазах.
 *
 * - `when` — `start | done | always`, по умолчанию `always`; поле остаётся
 *   только непустым и не `always`.
 * - `minContext` — показывать при `contextPct` сессии не меньше этого (0–100).
 * - `hideWithTask` — прятать, если у сессии есть задача вольта (`task` дампа).
 */
function normalizeCommands(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  for (const c of raw) {
    const label = commandField(c?.label);
    const text = commandField(c?.text);
    if (!label || !text) continue;
    const when = c.when === undefined || c.when === null || c.when === '' ? 'always' : c.when;
    if (!COMMAND_PHASES.includes(when)) continue;
    const entry = { label, text };
    if (when !== 'always') entry.when = when;
    if (Number.isFinite(c.minContext) && c.minContext >= 0 && c.minContext <= 100) entry.minContext = c.minContext;
    if (typeof c.hideWithTask === 'boolean') entry.hideWithTask = c.hideWithTask;
    out.push(entry);
  }
  return out;
}

/** Видна ли команда сейчас: порог контекста, привязанная задача. Фазу отсеивает `dockCommandsFor` раньше. */
function commandVisible(c, { contextPct = 0, hasTask = false }) {
  const minContext = c.minContext ?? implicitMinContext(c.text);
  // Ноль — «данных нет» (`normalizeProgress`): с порогом такая команда не видна.
  if (minContext > 0 && !(contextPct >= minContext)) return false;
  const hideWithTask = c.hideWithTask ?? implicitHideWithTask(c.text);
  return !(hideWithTask && hasTask);
}

/**
 * Верхний ряд доски для сессии (решение Стаса 03.12): закреплённые команды её
 * проекта, выученные скиллы фазы (`learned`, из `dock-skills.json`), общие
 * `dockCommands`. Проект — точным совпадением каталога владельца
 * (`projectCwd || cwd`), как у иконок окон.
 *
 * Сначала отбрасываются команды чужой фазы, потом дубли по `text`: закреплённые
 * главнее общих, общие — выученных, так что подпись из конфига побеждает.
 * Потом — команды, которым не хватает контекста или которые прячет задача.
 * Так спрятанная команда из конфига не уступает место своей выученной копии.
 *
 * `slots` — сколько клавиш под команды. Выученные получают только места,
 * оставшиеся после видимых закреплённых и общих (вариант a coord 03.12): иначе
 * десяток выученных вытеснил бы `compact`, `brs`, `head` с доски навсегда.
 * Скрытая общая команда (`/compact` ниже порога) своё место отдаёт выученной.
 * Без `slots` — все. Порядок на доске: закреплённые, выученные, общие.
 *
 * `phase` — `start | done`; без него фаза не проверяется.
 */
function dockCommandsFor(owner, cfg, {
  phase, learned = [], contextPct = 0, hasTask = false, slots,
} = {}) {
  const project = owner ? (cfg?.projects ?? []).find(p => p.cwd === owner) : null;
  const seen = new Set();
  const take = (list) => list
    .filter((c) => !phase || !c.when || c.when === phase)
    .filter((c) => {
      if (seen.has(c.text)) return false;
      seen.add(c.text);
      return true;
    });
  const pinned = take(project?.commands ?? []);
  const common = take(cfg?.dockCommands ?? []);
  const known = take(learned);
  const shown = (list) => list.filter((c) => commandVisible(c, { contextPct, hasTask }));
  const plain = ({ label, text }) => ({ label, text });
  const [p, c, l] = [shown(pinned), shown(common), shown(known)];
  const room = slots === undefined ? l.length : Math.max(0, slots - p.length - c.length);
  // Выученные помечены: на место последнего из них встаёт `копир.` доски.
  const learnedShown = l.slice(0, room).map(({ label, text }) => ({ label, text, learned: true }));
  return [...p.map(plain), ...learnedShown, ...c.map(plain)];
}

// Выученные скиллы (`dock-skills.json`, пишет ccfzf): до стольких на фазу.
const LEARNED_MAX = 10;

/**
 * Разбор `dock-skills.json` (контракт с ccfzf, решение Стаса 03.12):
 * `{version: 1, generated, projects: {<cwd>: {start: [...], done: [...]}}}` →
 * `{<cwd>: {start: [{label, text}], done: [...]}}`. Порядок — как в файле (там
 * уже по убыванию `score`). Чужая версия, не объект — пусто: выученных нет,
 * остальное работает. Элемент без текста или с управляющими символами
 * отбрасывается; подпись без `label` — текст без ведущего `/`.
 */
function normalizeDockSkills(raw) {
  if (!raw || typeof raw !== 'object' || raw.version !== 1) return {};
  const projects = raw.projects && typeof raw.projects === 'object' && !Array.isArray(raw.projects) ? raw.projects : {};
  const out = {};
  for (const [cwd, phases] of Object.entries(projects)) {
    if (!cwd || !phases || typeof phases !== 'object') continue;
    const entry = {};
    for (const phase of ['start', 'done']) {
      const list = Array.isArray(phases[phase]) ? phases[phase] : [];
      const items = [];
      for (const item of list) {
        const text = commandField(item?.text);
        if (!text) continue;
        const label = commandField(item.label) || text.replace(/^\//, '');
        if (!label || items.some((i) => i.text === text)) continue;
        items.push({ label, text });
        if (items.length >= LEARNED_MAX) break;
      }
      entry[phase] = items;
    }
    out[cwd] = entry;
  }
  return out;
}

function normalizeProjects(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  for (const p of raw) {
    if (!p || typeof p.name !== 'string' || !p.name || typeof p.cwd !== 'string' || !p.cwd) continue;
    const entry = { name: p.name, cwd: p.cwd };
    if (typeof p.hotkey === 'string' && p.hotkey.trim()) entry.hotkey = p.hotkey.trim();
    if (typeof p.profile === 'string') entry.profile = p.profile.trim();
    // Иконка окна сессий этого проекта (src/mqtt/window-icons.js); пусто — по профилю.
    if (typeof p.icon === 'string' && p.icon.trim()) entry.icon = p.icon.trim();
    // Тип проекта для группировки в ccfzf-picker; пустой — поля нет.
    const type = normalizeProjectType(p.type);
    if (type) entry.type = type;
    if (p.profiles && typeof p.profiles === 'object') {
      const profiles = {};
      // Годна строка сама по себе, а не непустая после trim: `{wt: ''}` —
      // явный отказ проекта от профиля wt, тот же смысл, что у плоского
      // `profile: ''`, и отбрасывать его как мусор нельзя — вся карта из
      // единственной такой записи исчезала бы вместе с самим отказом.
      for (const [term, value] of Object.entries(p.profiles)) {
        if (typeof value === 'string') profiles[term] = value.trim();
      }
      if (Object.keys(profiles).length) entry.profiles = profiles;
    }
    const badges = normalizeBadges(p.badges);
    if (badges.length) entry.badges = badges;
    // Пустой список — то же, что ключа нет: на доске только общие команды.
    const commands = normalizeCommands(p.commands);
    if (commands.length) entry.commands = commands;
    out.push(entry);
  }
  return out;
}

/**
 * Профиль для конкретного терминала.
 *
 * Профили — понятие не общее: у Windows Terminal они есть, у WezTerm нет
 * вовсе. Поэтому карта по имени терминала, а не одно поле: одно поле пришлось
 * бы либо подставлять всем подряд, либо угадывать, кому оно предназначалось.
 *
 * Старое плоское `profile` (и у проекта, и глобальное) читается как профиль
 * `wt`: конфиги написаны до реестра, и все они про Windows Terminal. Читай мы
 * его как «для любого терминала», первый же запуск WezTerm получил бы
 * аргументы, которых тот не понимает.
 *
 * Терминал, которому карта проекта ничего не назвала, получает профиль wt.
 * Флаг `-p` ему от этого не достанется (у WezTerm нет `profileArgs`), зато
 * имя проекта доезжает до удалённой команды через `{profileB64}`, и окно
 * красится в цвет проекта.
 *
 * Решает «назван ли ключ», а не «пусто ли значение»: `profiles: {wt: ''}` и
 * плоское `profile: ''` — это отказ проекта от профиля, сказанный явно, а не
 * «профиль не назначен». Судить по непустоте значения значило бы путать эти
 * два случая — и падать сквозь явный отказ к глобальному `cfg.profile`,
 * который проект как раз и отключил.
 */
function profileForTerminal(cwd, terminalName, cfg = {}) {
  const name = typeof terminalName === 'string' ? terminalName : '';
  const projects = Array.isArray(cfg.projects) ? cfg.projects : [];
  const hit = typeof cwd === 'string' && cwd ? projects.find(p => p.cwd === cwd) : undefined;
  if (hit?.profiles && name in hit.profiles) {
    const mapped = hit.profiles[name];
    return typeof mapped === 'string' ? mapped : '';
  }
  // Терминал без своей записи получает профиль wt: это ещё и имя проекта для
  // удалённой стороны ({profileB64} красит по нему окно WezTerm). Флагов
  // профиля чужому терминалу это не добавит — их даёт только его profileArgs.
  if (name !== 'wt') return profileForTerminal(cwd, 'wt', cfg);
  if (hit && typeof hit.profile === 'string') return hit.profile;
  if (hit && hit.profiles) return '';
  return typeof cfg.profile === 'string' ? cfg.profile : '';
}

// Подстановки шаблона запуска, все сразу (см. `planWtLaunch`).
const PLACEHOLDER = /\{(id|cwd|name|file|script|sessionId|promptFile|permissionMode|head|headId|childCwdRoot|profileB64|promptB64|specB64|profile)\}/g;

/**
 * Собрать описание запуска.
 *
 * Две дороги, и разводит их наличие `terminal`. С реестром команда
 * складывается: терминал, его аргументы, профильные аргументы, хвост из
 * `launch.args`. Без реестра — прежняя дорога старого конфига, где терминал и
 * хвост лежат в `launch` одним списком, а профиль вставляет `applyWtProfile`.
 *
 * Подстановка идёт по собранному списку, а не по хвосту: `{profile}` стоит в
 * профильных аргументах, `{id}`/`{cwd}`/`{name}` — в хвосте, и разделять два
 * прохода было бы двумя местами, где легко забыть про новую подстановку.
 *
 * `retry` — блок шаблона для переподключения (у зовущих — `claudeWt.launch`,
 * `ccfzf --session {id} --kiosk`). У терминала с `reconnect: true` хвост
 * тогда уходит обёртке переподключения (`reconnectWrapper`) вместе с командой повтора, где
 * `{id}` — id этой сессии. Повтор только по id: исходная команда при повторе
 * завела бы пустую тёзку (`claude -n`) или снова отдала первый промпт
 * (`launchSession`). Поэтому обёртки нет, если id неизвестен или шаблон его не
 * передаёт удалённой стороне (`{id}` / `{sessionId}`, у входящих — внутри
 * `{specB64}`): тогда claude этого id не знает, и возобновлять по нему нечего.
 */
function planWtLaunch({ launch, vars = {}, profile, terminal, retry }) {
  const id = vars.id ?? '';
  const safeCwd = escapeForSingleQuoted(vars.cwd ?? '');
  const safeName = escapeForSingleQuoted(vars.name ?? '');
  // `{file}` / `{script}` — у шаблона входящих из Telegram (`launchInbox`):
  // путь файла относительно каталога и скрипт, которому его отдать. Экранируются
  // так же, как `{cwd}`, — шаблон сам оборачивает их в `'…'`.
  const safeFile = escapeForSingleQuoted(vars.file ?? '');
  const safeScript = escapeForSingleQuoted(vars.script ?? '');
  // У шаблона окна для head-session (`launchSession`): всё, что обёртке
  // `claude-wt-new` нужно сверх каталога и имени. Экранируются так же —
  // шаблон оборачивает каждое в `'…'`.
  // `childCwdRoot` — корень каталогов детей для обёртки
  // (`CCFZF_CHILD_CWD_ROOT`), пусто — обёртка корень не проверяет.
  const sessionVars = Object.fromEntries(['sessionId', 'promptFile', 'permissionMode', 'head', 'headId', 'childCwdRoot']
    .map(key => [key, escapeForSingleQuoted(vars[key] ?? '')]));
  // `{promptB64}` — у шаблона с первым промптом (`promptLaunch`). Уже base64:
  // в нём нет ни кавычек, ни `;`, ни `$`, экранировать нечего.
  const promptB64 = typeof vars.promptB64 === 'string' ? vars.promptB64 : '';
  // `{specB64}` — у шаблона входящих с spec (`launchInboxSpec`): base64-JSON
  // `claude-wt inbox open --spec`. Тоже уже base64, экранировать нечего.
  const specB64 = typeof vars.specB64 === 'string' ? vars.specB64 : '';
  const wanted = typeof profile === 'string' ? profile : '';
  // Для удалённой стороны: профиль уходит в OSC 1337 SetUserVar, а протокол
  // требует base64. Заодно имя не нужно экранировать — в base64 нет кавычек.
  const profileB64 = wanted ? Buffer.from(wanted, 'utf8').toString('base64') : '';
  // Один проход по исходному шаблону: подставленное значение (имя файла, имя
  // сессии) заново не разбирается, и `{specB64}` в имени файла остаётся именем.
  const values = {
    id,
    cwd: safeCwd,
    name: safeName,
    file: safeFile,
    script: safeScript,
    ...sessionVars,
    profileB64,
    promptB64,
    specB64,
    profile: wanted,
  };
  const substitute = arg => String(arg)
    .replace(PLACEHOLDER, (_, key) => values[key]);
  const tail = launch?.args ?? [];
  if (!terminal?.command) {
    return { command: launch?.command, args: applyWtProfile(tail.map(substitute), profile) };
  }
  const profileArgs = wanted && Array.isArray(terminal.profileArgs) ? terminal.profileArgs : [];
  const head = [...(terminal.args ?? []), ...profileArgs].map(substitute);
  const body = tail.map(substitute);
  const retryId = vars.id || vars.sessionId || '';
  const passesId = tail.some(a => /\{(id|sessionId|specB64)\}/.test(String(a)));
  const retryTail = Array.isArray(retry?.args) ? retry.args : [];
  if (terminal.reconnect && retryId && passesId && retryTail.length && body.length) {
    const again = retryTail.map(arg => substitute(String(arg).replaceAll('{id}', retryId)));
    return {
      command: terminal.command,
      args: [...head, ...reconnectWrapper(), '--retry', encodeArgv(again), '--', ...body],
    };
  }
  return { command: terminal.command, args: [...head, ...body] };
}

/**
 * Build the spawn descriptor for a fresh Claude session in a project folder.
 * `{cwd}`, `{name}` and `{sessionId}` in each arg are replaced with
 * single-quote-safe text (templates should wrap them in `'…'` themselves).
 * `{sessionId}` is the id the caller made up for `claude --session-id`: with
 * it the window can reconnect to the same conversation (see `retry` above).
 */
function planLaunchNew({ launchNew, cwd, name, sessionId, promptB64, profile, terminal, retry }) {
  return planWtLaunch({ launch: launchNew, vars: { cwd, name, sessionId, promptB64 }, profile, terminal, retry });
}

/**
 * Предел первого промпта в байтах UTF-8.
 *
 * Промпт едет в командной строке терминала base64-ом (треть сверху), а у
 * Windows на всю строку 32767 знаков, и в ней же ssh, профиль и шаблон.
 * 8 КБ оставляют запас вдвое. Такой же предел стоит у пикера
 * (`PROMPT_MAX_BYTES` в open-strategy.js): там его видит человек до
 * отправки, здесь — сито для чужого тела.
 */
const PROMPT_MAX_BYTES = 8192;

/**
 * Промпт из тела просьбы `terminal-prompt` — или причина отказа.
 *
 * Знаки не просеиваются вовсе: кавычки, `;`, `$`, переводы строк — обычный
 * текст промпта, и до шелла он доезжает только base64-ом.
 */
function promptFromRequest(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return { error: 'terminal-prompt needs a non-empty prompt' };
  const text = raw.trim();
  const bytes = Buffer.byteLength(text, 'utf8');
  if (bytes > PROMPT_MAX_BYTES) {
    return { error: `prompt is ${bytes} bytes, the limit is ${PROMPT_MAX_BYTES}` };
  }
  return { prompt: text, promptB64: Buffer.from(text, 'utf8').toString('base64') };
}

// Хвост, который уносит промпт в claude: позиционный аргумент после `--`,
// раскодированный уже на той стороне ssh. Знаки здесь только те, что
// переживают и wt.exe, и ssh: ни `;`, ни одинарной кавычки.
const PROMPT_TAIL = ' -- "$(printf %s {promptB64} | base64 --decode)"';

/**
 * Шаблон окна новой сессии с первым промптом.
 *
 * Свой `claudeWt.launchPrompt` главнее. Нет его — шаблон выводится из уже
 * настроенного `launchNew`, чтобы живой конфиг не пришлось править
 * (решение head 2026-11-21): в аргументе с `$SHELL -ic '…'` хвост
 * `PROMPT_TAIL` встаёт перед закрывающей кавычкой скрипта, если в скрипте
 * зовётся `claude`. Только внутри `-ic '…'`: в старой форме
 * `cd '{cwd}' && exec claude -n '{name}'` кавычки стоят у аргументов, и
 * «первая кавычка после claude» попала бы внутрь `'{name}'` — команда
 * собралась бы, но не та. Такой шаблон — отказ, а не догадка.
 *
 * С `model` и `effort` промпт встаёт после флагов из `modelLaunch`. Свой
 * `launchPrompt` их не несёт, поэтому с ним и любым из них - `null`.
 *
 * @returns {{ args: string[], command?: string } | null}
 */
function promptLaunch(cfg, model = '', effort = '') {
  const flagged = model || effort;
  if (flagged && cfg?.launchPrompt?.args?.length) return null;
  const base = flagged ? { launchNew: modelLaunch(cfg, model, effort) } : cfg;
  return deriveLaunch(base, 'launchPrompt', 'launchNew', CLAUDE_SCRIPT, (_, body) => `${body}${PROMPT_TAIL}'`);
}

// Команда возобновления, за которой ничего нет (или только закрывающая
// кавычка `-ic '…'`): хвост после других флагов увёл бы их в текст сообщения.
const RESUME_COMMAND_END = /\bccfzf\s+--session\s+\{id\}(?:\s+--kiosk)?(?=\s*(?:'|$))/;

/**
 * Шаблон окна возобновлённой сессии с первым сообщением (ответ закрытой сессии
 * из Answer). Выводится из `claudeWt.launch`, как `promptLaunch` из
 * `launchNew`. Два `--`: первый забирает ccfzf, второй нужен claude для
 * текста, начинающегося с `-`.
 *
 * @returns {{ args: string[], command?: string } | null}
 */
function resumePromptLaunch(cfg) {
  const launch = deriveLaunch(cfg, null, 'launch', RESUME_COMMAND_END, command => `${command} --${PROMPT_TAIL}`);
  // Команда — последний аргумент: всё после неё ssh приклеил бы за текстом.
  return launch?.args.at(-1)?.includes(PROMPT_TAIL) ? launch : null;
}

// Скрипт `-ic '… claude …'` в удалённой команде `launchNew`: хвосты промпта и
// модели встают перед его закрывающей кавычкой.
const CLAUDE_SCRIPT = /(-ic\s+'[^']*\bclaude\b[^']*)'/;

// Образец модели одинаков у пикера и здесь. Тело http приходит без
// авторизации, а модель попадает в командную строку шелла: всё, что не
// прошло образец, - отказ, а не экранирование.
const MODEL_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

/**
 * Модель из тела просьбы `terminal-new` / `terminal-prompt` - или причина отказа. Нет модели
 * (`undefined`, `''`) - `{ model: '' }`: модель по умолчанию.
 */
function modelFromRequest(raw) {
  if (raw === undefined || raw === '') return { model: '' };
  if (typeof raw !== 'string' || !MODEL_RE.test(raw)) {
    return { error: 'model must match [A-Za-z0-9][A-Za-z0-9._-]*' };
  }
  return { model: raw };
}

// Значения `claude --effort`. Список закрытый по той же причине, что образец
// модели: значение из тела http попадает в командную строку шелла.
const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];

/**
 * Effort из тела просьбы `terminal-prompt` - или причина отказа. Нет effort
 * (`undefined`, `''`) - `{ effort: '' }`: effort по умолчанию.
 */
function effortFromRequest(raw) {
  if (raw === undefined || raw === '') return { effort: '' };
  if (!EFFORTS.includes(raw)) return { error: `effort must be one of ${EFFORTS.join(', ')}` };
  return { effort: raw };
}

/**
 * Шаблон окна новой сессии с `--model` и `--effort`: `launchNew` с флагами внутри
 * скрипта `$SHELL -ic '… claude …'`, как у `promptLaunch`; пустой флаг не
 * пишется. Своего блока в конфиге у них нет, живой конфиг править не нужно.
 * Скрипта с claude нет - `null`: молча открыть сессию с умолчаниями нельзя.
 * `model` и `effort` уже прошли `modelFromRequest` и `effortFromRequest`.
 *
 * @returns {{ args: string[], command?: string } | null}
 */
function modelLaunch(cfg, model, effort = '') {
  const flags = (model ? ` --model ${model}` : '') + (effort ? ` --effort ${effort}` : '');
  return deriveLaunch(cfg, null, 'launchNew', CLAUDE_SCRIPT, (_, body) => `${body}${flags}'`);
}

/**
 * Свой блок `ownKey` с непустыми `args` — он. Иначе шаблон из блока `baseKey`:
 * первый аргумент, где нашлось `re`, правится `replace` (как у
 * `String.replace`), остальное как было. Не нашлось — `null`.
 */
function deriveLaunch(cfg, ownKey, baseKey, re, replace) {
  const own = cfg?.[ownKey];
  if (Array.isArray(own?.args) && own.args.length) return own;
  const base = cfg?.[baseKey];
  const args = Array.isArray(base?.args) ? base.args : [];
  const at = args.findIndex(a => re.test(String(a)));
  if (at === -1) return null;
  return { ...base, args: args.map((a, i) => (i === at ? String(a).replace(re, replace) : a)) };
}

// Удалённая команда возобновления в `claudeWt.launch`: `ccfzf --session {id}`.
// Её же меняет `agentLaunch` на открытие нового агента в каталоге.
const SESSION_RESUME = /\bccfzf\s+--session\s+\{id\}/;

/**
 * Шаблон окна нового агента `id` в каталоге («Открыть в codex», «Open in
 * Antigravity» пикера, просьба `claude-<id>-new`); агент без `openNew` — `null`.
 *
 * Свой блок (`claudeWt.launchCodex`, `claudeWt.launchAgy`) главнее. Нет его —
 * шаблон выводится из уже настроенного `launch` (`ccfzf --session {id}
 * --kiosk`): `--session {id}` меняется на `--codex-new '{cwd}'` (флаг из
 * таблицы агентов), остальное (ssh, хост, `--kiosk`) остаётся. Так живой конфиг
 * править не нужно, как у `promptLaunch`. В `launch` нет `ccfzf --session {id}`
 * — `null`: догадываться, куда вставить каталог, нельзя.
 *
 * `{cwd}` в одинарных кавычках: `planWtLaunch` экранирует его под них.
 *
 * @returns {{ args: string[], command?: string } | null}
 */
function agentLaunch(cfg, id) {
  const { openNew } = vendorOf(id);
  if (!openNew) return null;
  return deriveLaunch(cfg, openNew.launchKey, 'launch', SESSION_RESUME, `ccfzf ${openNew.ccfzfFlag} '{cwd}'`);
}

// `ccfzf --session {id}` вместе с `--kiosk`: у шелла его нет, это флаг ccfzf.
const SESSION_RESUME_KIOSK = /\bccfzf\s+--session\s+\{id\}(?:\s+--kiosk)?/;
// Шелл в каталоге, как «Open terminal» пикера (`terminalCommand`): через
// интерактивный `$SHELL -ic`, чтобы отработал rc, и каталог отдельным
// аргументом `$1`, без склейки строк.
const SHELL_IN_DIR = `exec $SHELL -ic 'cd -- "$1" && exec $SHELL -i' claude-wt '{cwd}'`;

/**
 * Шаблон окна с шеллом в каталоге сессии (пункт `terminal` меню «ещё…»
 * доски). Свой `claudeWt.launchShell` главнее. Нет его — выводится из
 * `launch`, как у `agentLaunch`: `ccfzf --session {id} [--kiosk]` меняется на
 * `SHELL_IN_DIR`, ssh, хост и профиль остаются. Нечего заменить — `null`.
 *
 * @returns {{ args: string[], command?: string } | null}
 */
function shellLaunch(cfg) {
  // Функцией, а не строкой: в строке замены `$1` и `$S…` читались бы как ссылки.
  return deriveLaunch(cfg, 'launchShell', 'launch', SESSION_RESUME_KIOSK, () => SHELL_IN_DIR);
}

/**
 * Что не так с каталогом для нового codex, или пустая строка.
 *
 * Каталог приходит в теле просьбы с чужой машины (слушатель без авторизации)
 * и уезжает в командную строку WT → ssh → шелл. Экранирование одинарных
 * кавычек делает `planWtLaunch`; здесь отсекается то, что оно не спасает:
 * `;` — разделитель панелей у wt.exe, управляющие символы (перевод строки)
 * рвут командную строку. Путь — абсолютный путь стороны ssh (pc-virt):
 * у местных каталогов Windows codex-шины нет.
 */
function codexCwdProblem(cwd) {
  if (typeof cwd !== 'string' || !cwd.trim()) return 'нужен cwd';
  const dir = cwd.trim();
  if (!dir.startsWith('/')) return `cwd должен быть абсолютным путём на ssh-стороне: ${dir}`;
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f;]/.test(dir)) return 'cwd содержит ; или управляющие символы';
  if (dir.length > 1024) return 'cwd длиннее 1024 знаков';
  return '';
}

/**
 * Шаблон окна нового агента с первым промптом (просьба `terminal-agent-prompt`):
 * `agentLaunch`, где за `ccfzf --<id>-new '{cwd}'` встают имя и промпт base64-ом,
 * остальное как было. Свой блок другой формы — `null`: вставить некуда, а открыть
 * агента без задачи хуже отказа.
 *
 * @returns {{ args: string[], command?: string } | null}
 */
function agentPromptLaunch(cfg, id, background = false) {
  const base = agentLaunch(cfg, id);
  if (!base) return null;
  const opening = new RegExp(`\\bccfzf\\s+${vendorOf(id).openNew.ccfzfFlag}\\s+'\\{cwd\\}'`);
  return deriveLaunch({ base }, null, 'base', opening, m => `${m} --name '{name}' --prompt-b64 {promptB64}` + (background ? ' --spawn-id {sessionId}' : ''));
}

/**
 * Точка курсора из тела просьбы — или `null`.
 *
 * Тело пишет чужая машина (пикер), поэтому поле просеивается, а не читается на
 * веру: строка, `NaN` и бесконечность доехали бы до `setBounds` и поставили бы
 * окно неизвестно куда, а сказать об этом было бы некому — ответа у публикации
 * нет. `null` значит «ставь как ставил», и так же выглядит просьба пикера
 * прежней версии да и просто выключенная у человека галка.
 *
 * Нуль и отрицательные — обычные значения, а не «пусто»: начало координат у
 * главного монитора, и экран слева от него весь в минусе.
 *
 * `noAutoplace` — просьба пикера не расставлять это окно вовсе (Ctrl на строке
 * списка). Едет она **внутри точки**, а не рядом с ней, и это решение: пометка
 * ставится на той же дороге, какой ставится окно по курсору
 * (`placeByCursor`), то есть без точки не значила бы ничего. Врозь эти два
 * поля пришлось бы тащить через шесть чужих сигнатур подряд, и забытая молчала
 * бы: окно встало бы верно и через секунду уехало в слот.
 */
function parseCursorPoint(raw, opts = {}) {
  if (!raw || typeof raw !== 'object') return null;
  const { x, y } = raw;
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  return { x, y, noAutoplace: opts.noAutoplace === true };
}

/**
 * Где встать окну размера `size` на мониторе `monBounds`.
 *
 * Посередине, а не в углу: угол — это место, куда уже могли поставить прошлое
 * окно, и стопка терминалов друг на друге читается как «ничего не открылось».
 * Центр же виден сразу и не зависит от того, что на экране уже стоит.
 *
 * Окно шире или выше монитора прижимается к его началу: отрицательная доля
 * увела бы его за край, а у окна терминала там нечего хватать мышью. То же
 * правило и по той же причине, что у `center_axis` в пикере.
 */
function centerOnMonitor(monBounds, size) {
  const axis = (start, span, want) => start + Math.max(0, Math.round((span - want) / 2));
  return {
    x: axis(monBounds.x, monBounds.width, size.width),
    y: axis(monBounds.y, monBounds.height, size.height),
  };
}

export {
  PROMPT_MAX_BYTES,
  promptFromRequest,
  promptLaunch,
  resumePromptLaunch,
  modelFromRequest, effortFromRequest, modelLaunch,
  agentLaunch, agentPromptLaunch, shellLaunch,
  codexCwdProblem,
  basenameOfCwd,
  parseCursorPoint,
  centerOnMonitor,
  sessionNameFor,
  pickOpenProjectSession,
  escapeForSingleQuoted,
  normalizeProjects,
  normalizeBadges,
  normalizeVendorBadges,
  normalizeCommands,
  dockCommandsFor,
  normalizeDockSkills,
  normalizeProjectType,
  profileForTerminal,
  planWtLaunch,
  planLaunchNew,
  reconnectWrapper,
};
