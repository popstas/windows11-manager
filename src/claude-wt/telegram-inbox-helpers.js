/**
 * Входящие (Telegram, почта, …): чистая часть наблюдателя. Без I/O.
 *
 * Входящих может быть несколько: список `claudeWt.inboxes`, у каждого своя
 * папка, свой скрипт и свой файл состояния (`resolveInboxes`). Telegram — тоже
 * элемент списка, `name: telegram`: приставка сессии `tg` и файл состояния
 * `telegram-inbox.json` выводятся из этого имени (`sessionPrefixFor`,
 * `inboxStatePathNextTo`). Блок `claudeWt.telegramInbox` не читается.
 *
 * Цепочка у Telegram: telegram-resender на pc-virt кладёт файл на каждую
 * пересылку в `files/incoming-telegram/` vault'а, syncthing довозит его сюда,
 * наблюдатель (`src/mqtt/telegram-inbox.js`) видит новый файл и открывает окно
 * терминала с сессией `tg-<имя>` (или по шаблону `sessionName`) — тем же путём, что проектный хоткей, только
 * без поиска уже открытого окна: каждая пересылка — своя сессия и своё окно.
 */
import {
  hasControlChar,
  DEFAULT_DUPLICATES_DIR,
  DEFAULT_INBOX_LOG,
  DEFAULT_PROCESSED_DIR,
  isDirName,
  isFileDir,
  isLogPath,
  isSkillName,
} from './inbox-spec-helpers.js';

const STATE_VERSION = 1;

// Символы, которые не доживут до удалённого шелла. `;` — разделитель команд
// для Windows Terminal, кавычки ломаются по дороге wt → ssh (см. правило про
// позиционные аргументы в launchNew), `$` и обратная кавычка раскрылись бы на
// той стороне, `\` Windows разбирает в командной строке по-своему.
// Управляющие символы — отдельной проверкой: в регулярке их не любит линтер.
const UNSAFE_NAME = /[;"'`$\\]/;

/**
 * Почему файл не открывается — или `null`, если открывается.
 *
 * Смотрится только имя в корне каталога: подкаталоги (`processed/`) сюда не
 * попадают вовсе, их отсекает зовущий по `isFile`.
 */
function inboxSkipReason(name) {
  const n = typeof name === 'string' ? name : '';
  if (!n) return 'empty name';
  // `.syncthing.<имя>.tmp` начинается с точки и отсекается здесь же.
  if (n.startsWith('.')) return 'hidden or syncthing temp file';
  if (n.startsWith('~syncthing~')) return 'syncthing temp file';
  if (n.includes('.sync-conflict-')) return 'syncthing conflict copy';
  if (!/\.md$/i.test(n)) return 'not a .md file';
  if (UNSAFE_NAME.test(n) || hasControlChar(n)) return 'name has characters the launch command cannot carry';
  return null;
}

/**
 * Временный файл syncthing: появляется на каждую доставку и тут же
 * переименовывается в настоящий. Пропускается молча — строка «skip» на каждую
 * пересылку была бы шумом, а не сведением.
 */
function isSyncthingTemp(name) {
  const n = typeof name === 'string' ? name : '';
  return n.startsWith('~syncthing~') || /^\.syncthing\..*\.tmp$/.test(n);
}

const DEFAULT_SESSION_NAME = 'tg-{base}';
const TELEGRAM_NAME = 'telegram';

/** Приставка имени сессии по умолчанию: `tg` у telegram (как было), иначе имя inbox. */
function sessionPrefixFor(name = TELEGRAM_NAME) {
  return name === TELEGRAM_NAME ? 'tg' : name;
}

// Имя файла от telegram-resender: `2026-11-06_06-04-22_Olgazdez_424254.md`.
// `_` в имени пользователя Telegram разрешён, поэтому id — последний числовой
// кусок, а пользователь — всё между временем и им.
const INBOX_FILE_NAME = /^(\d{4}-\d{2}-\d{2})_(\d{2}-\d{2}-\d{2})_(.+)_(\d+)\.md$/i;
const PARSED_KEYS = ['date', 'time', 'user', 'id'];

/** `<date>_<time>_<user>_<id>.md` → части имени; другой формат — `null`. */
function parseInboxFileName(name) {
  const m = INBOX_FILE_NAME.exec(String(name ?? ''));
  if (!m) return null;
  const [, date, time, user, id] = m;
  return { base: String(name).replace(/\.md$/i, ''), date, time, user, id };
}

/**
 * Имя сессии по шаблону `sessionName` inbox'а.
 *
 * Подстановки: `{base}` (имя без `.md`) у любого файла, `{date}`, `{time}`,
 * `{user}`, `{id}` — у файла формата `<date>_<time>_<user>_<id>.md`, `{task}` —
 * из `extra.task` (id задачи из текста файла, см. `taskIdFromText`).
 * Незнакомая подстановка остаётся как есть. Не вышло — `<prefix>-{base}`
 * (`tg-{base}` у telegram) и `warning` для журнала: файл всё равно должен
 * открыться.
 */
function inboxSessionName(file, template = DEFAULT_SESSION_NAME, prefix = 'tg', extra = {}) {
  const base = String(file).replace(/\.md$/i, '');
  const fallback = `${prefix}-${base}`;
  const tpl = template || `${prefix}-{base}`;
  const parsed = parseInboxFileName(file);
  if (!parsed && PARSED_KEYS.some(k => tpl.includes(`{${k}}`))) {
    return { name: fallback, warning: `name does not match <date>_<time>_<user>_<id>.md, session named ${fallback}` };
  }
  const task = str(extra?.task);
  if (!task && tpl.includes('{task}')) {
    return { name: fallback, warning: `no task link in the file for {task}, session named ${fallback}` };
  }
  const vars = { base, ...parsed, task };
  const name = tpl.replace(/\{(base|date|time|user|id|task)\}/g, (_, k) => vars[k]).trim();
  // `-имя` команда на той стороне приняла бы за флаг `claude`.
  if (!name || name.startsWith('-') || UNSAFE_NAME.test(name) || hasControlChar(name)) {
    return { name: fallback, warning: `sessionName '${tpl}' gives a name the launch command cannot carry, session named ${fallback}` };
  }
  return { name, warning: null };
}

// Ссылка на задачу в тексте: `https://tagilcity.planfix.com/task/933149/?comment=…`.
const TASK_LINK = /\/task\/(\d+)/;

/** Id первой задачи в тексте файла (`…/task/<id>`) или `''`. */
function taskIdFromText(text) {
  const m = TASK_LINK.exec(typeof text === 'string' ? text : '');
  return m ? m[1] : '';
}

/**
 * Шаблон имени для файла: `sessionNameByUser[<user>]` (регистр не важен, как у
 * имён Telegram), иначе `sessionName` inbox'а.
 */
function inboxTemplateFor(cfg, file) {
  const user = parseInboxFileName(file)?.user?.toLowerCase();
  return (user && cfg?.sessionNameByUser?.[user]) || cfg?.sessionName || '';
}

/**
 * Скилл файла: `skillByUser[<user>]` (регистр не важен), иначе `skill`
 * inbox'а. У inbox'а со `script` скилла нет — `''`.
 */
function inboxSkillFor(cfg, file) {
  const user = parseInboxFileName(file)?.user?.toLowerCase();
  return (user && cfg?.skillByUser?.[user]) || cfg?.skill || '';
}

/**
 * Имя сессии файла по конфигу inbox'а. Шаблон отправителя с `{task}`, а
 * ссылки на задачу в тексте нет (уведомление про контакт, файл не прочитался)
 * — имя по общему `sessionName`, с `warning`: шаблон отправителя уточняет
 * общий, а не заменяет его.
 */
function inboxSessionNameFor(file, cfg, text = null) {
  const prefix = cfg?.sessionPrefix ?? 'tg';
  const template = inboxTemplateFor(cfg, file);
  const task = taskIdFromText(text);
  if (template !== cfg?.sessionName && template.includes('{task}') && !task) {
    const res = inboxSessionName(file, cfg?.sessionName, prefix, { task });
    return { name: res.name, warning: res.warning ?? `no task link in the file, session named by sessionName: ${res.name}` };
  }
  return inboxSessionName(file, template, prefix, { task });
}

/**
 * Повтор имени — с номером: `a`, `a-2`, `a-3`. Окно ищется по заголовку, а
 * заголовок — имя сессии: два окна с одним именем путают фокус.
 */
function uniqueSessionName(name, used = new Set()) {
  if (!used.has(name)) return name;
  let n = 2;
  while (used.has(`${name}-${n}`)) n += 1;
  return `${name}-${n}`;
}

/** Отметки повтора (файл → когда) — только у файлов, которые ещё помнятся. */
function keepRetriedOf(retried = {}, processed = {}) {
  const out = {};
  for (const [file, at] of Object.entries(retried ?? {})) {
    if (Object.hasOwn(processed, file) && Number.isFinite(at)) out[file] = at;
  }
  return out;
}

/** Выданные имена сессий — только у файлов, которые ещё помнятся. */
function keepSessionsOf(sessions = {}, processed = {}) {
  const out = {};
  for (const [file, name] of Object.entries(sessions ?? {})) {
    if (Object.hasOwn(processed, file) && typeof name === 'string') out[file] = name;
  }
  return out;
}

/** Путь файла относительно `cwd` той стороны: `files/incoming-telegram/<имя>.md`. */
function inboxRemoteFile(fileDir, name) {
  const dir = String(fileDir ?? '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  return dir ? `${dir}/${name}` : String(name);
}

/**
 * `sessionNameByUser` из конфига: отправитель (ключ в нижнем регистре) →
 * шаблон. Пустые ключи и значения, не строки — мимо; объект без прототипа,
 * чтобы отправитель `constructor` не нашёл чужого.
 */
function userTemplates(raw) {
  const out = Object.create(null);
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [user, tpl] of Object.entries(raw)) {
    const u = str(user).toLowerCase();
    const t = str(tpl);
    if (u && t) out[u] = t;
  }
  return out;
}

const positive = (v, fallback) => (Number.isFinite(v) && v >= 0 ? v : fallback);

const str = v => (typeof v === 'string' ? v.trim() : '');

/**
 * Один inbox после умолчаний — с проверкой, хватает ли его для запуска.
 * `problem` — строка для журнала, `null` — можно работать. `name` — имя
 * inbox (`telegram` по умолчанию), `label` — как он назван в конфиге, для
 * текста проблемы.
 */
function normalizeInboxConfig(raw = {}, {
  statePath = '', name = TELEGRAM_NAME, label = `claudeWt.inboxes[${name}]`, inboxBackground,
} = {}) {
  const prefix = sessionPrefixFor(name);
  const cfg = {
    name,
    sessionPrefix: prefix,
    enabled: raw.enabled === true,
    dir: str(raw.dir),
    cwd: str(raw.cwd),
    script: str(raw.script),
    // Запуск без скрипта: `claude-wt inbox open` с spec (`launchInboxSpec`).
    skill: str(raw.skill),
    skillByUser: userTemplates(raw.skillByUser),
    once: raw.once === true,
    processedDir: str(raw.processedDir) || DEFAULT_PROCESSED_DIR,
    duplicatesDir: str(raw.duplicatesDir) || DEFAULT_DUPLICATES_DIR,
    log: str(raw.log) || DEFAULT_INBOX_LOG,
    fileDir: str(raw.fileDir),
    terminal: str(raw.terminal),
    sessionName: str(raw.sessionName) || `${prefix}-{base}`,
    sessionNameByUser: userTemplates(raw.sessionNameByUser),
    statePath: str(raw.statePath) || inboxStatePathNextTo(statePath, name),
    pollMs: Math.max(250, positive(raw.pollMs, 3000)),
    settleMs: positive(raw.settleMs, 2000),
    gapMs: positive(raw.gapMs, 1000),
    // Своё значение элемента сильнее общей `claudeWt.inboxBackground` (умолчание — да).
    background: typeof raw.background === 'boolean' ? raw.background : inboxBackground !== false,
  };
  let problem = null;
  if (!cfg.dir) problem = `${label}.dir is not set`;
  else if (!cfg.cwd) problem = `${label}.cwd is not set`;
  else if (cfg.script && cfg.skill) problem = `${label}: set either script or skill, not both`;
  else if (!cfg.script && !cfg.skill) problem = `${label}.script is not set (or set ${label}.skill)`;
  else if (cfg.skill && !isSkillName(cfg.skill)) problem = `${label}.skill '${cfg.skill}' is not a skill name (no spaces, slashes or quotes)`;
  else if (Object.keys(cfg.skillByUser).length && !cfg.skill) problem = `${label}.skillByUser needs ${label}.skill as the default`;
  else if (Object.values(cfg.skillByUser).some(v => !isSkillName(v))) problem = `${label}.skillByUser has a value that is not a skill name`;
  else if (!isDirName(cfg.processedDir)) problem = `${label}.processedDir '${cfg.processedDir}' must be one folder name`;
  else if (!isDirName(cfg.duplicatesDir)) problem = `${label}.duplicatesDir '${cfg.duplicatesDir}' must be one folder name`;
  else if (cfg.skill && cfg.processedDir.toLowerCase() === cfg.duplicatesDir.toLowerCase()) problem = `${label}: processedDir and duplicatesDir must differ`;
  else if (cfg.skill && !cfg.fileDir) problem = `${label}.fileDir is not set`;
  else if (cfg.skill && !isFileDir(cfg.fileDir)) problem = `${label}.fileDir '${cfg.fileDir}' must be a relative folder without .. and quotes`;
  else if (cfg.skill && !isLogPath(cfg.log)) problem = `${label}.log '${cfg.log}' must be an absolute path or start with ~/`;
  else if (!cfg.statePath) problem = `neither ${label}.statePath nor claudeWt.statePath is set`;
  return { cfg, problem };
}

/**
 * Файл состояния рядом с `claudeWt.statePath` — как у `no-autoplace.js`:
 * `<name>-inbox.json`. У telegram это прежний `telegram-inbox.json` — смени
 * его имя, и после деплоя наблюдатель заново открыл бы всё, что лежит в папке.
 */
function inboxStatePathNextTo(statePath, name = TELEGRAM_NAME) {
  const p = typeof statePath === 'string' ? statePath.trim() : '';
  if (!p) return '';
  const file = `${name}-inbox.json`;
  const cut = Math.max(p.lastIndexOf('/'), p.lastIndexOf('\\'));
  return cut < 0 ? file : `${p.slice(0, cut + 1)}${file}`;
}

/**
 * Строка для журнала, если в конфиге остался удалённый блок
 * `claudeWt.telegramInbox`: он больше не читается, и без предупреждения
 * наблюдатель telegram пропал бы молча. Нет блока — `null`.
 */
function legacyTelegramInboxWarning(claude) {
  const block = claude?.telegramInbox;
  if (block === undefined || block === null) return null;
  return 'claudeWt.telegramInbox больше не читается, перенеси в inboxes как name: telegram';
}

// Имя inbox идёт в имя файла состояния и в журнал: латиница, цифры, `-`, `_`.
const INBOX_NAME = /^[a-z0-9][a-z0-9_-]*$/i;

/** Путь для сравнения: Windows не различает регистр и слэши, хвостовой слэш ничего не значит. */
function samePathKey(p) {
  return String(p ?? '').trim().replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
}

/**
 * Список inbox'ов из `claudeWt.inboxes`, в порядке списка. Умолчаний у
 * элементов нет: inbox без `script` или `skill` — проблема в журнале, а не
 * чужой скрипт.
 *
 * Повтор — ошибка, первый побеждает: живой telegram не должен пропасть из-за
 * неудачной добавки. Повтором считается то же имя (у любых элементов) и, у
 * включённых и годных к запуску, та же папка или тот же файл состояния — два
 * наблюдателя на одной папке открыли бы каждое письмо дважды.
 *
 * @returns {{ inboxes: Array<{ name: string, label: string, cfg: object, problem: string|null }>, errors: string[] }}
 */
function resolveInboxes(claude = {}) {
  const c = claude ?? {};
  const errors = [];
  const candidates = [];
  const list = c.inboxes;
  if (list != null && !Array.isArray(list)) {
    errors.push('claudeWt.inboxes is not a list, ignored');
  } else if (Array.isArray(list)) {
    list.forEach((raw, i) => {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        errors.push(`claudeWt.inboxes[${i}] is not a map, skipped`);
        return;
      }
      const name = str(raw.name);
      if (!INBOX_NAME.test(name)) {
        errors.push(`claudeWt.inboxes[${i}]: name ${name ? `'${name}' ` : ''}must be latin letters, digits, - or _, skipped`);
        return;
      }
      candidates.push({ name, label: `claudeWt.inboxes[${name}]`, raw });
    });
  }

  const inboxes = [];
  const names = new Map();
  const dirs = new Map();
  const states = new Map();
  for (const { name, label, raw } of candidates) {
    const key = name.toLowerCase();
    if (names.has(key)) {
      errors.push(`${label}: name '${name}' is already used by ${names.get(key)}, skipped`);
      continue;
    }
    names.set(key, label);
    const { cfg, problem } = normalizeInboxConfig(raw, { statePath: c.statePath, name, label, inboxBackground: c.inboxBackground });
    if (cfg.enabled && !problem) {
      const dirKey = samePathKey(cfg.dir);
      const stateKey = samePathKey(cfg.statePath);
      if (dirs.has(dirKey)) {
        errors.push(`${label}: dir ${cfg.dir} is already watched by ${dirs.get(dirKey)}, skipped`);
        continue;
      }
      if (states.has(stateKey)) {
        errors.push(`${label}: statePath ${cfg.statePath} is already used by ${states.get(stateKey)}, skipped`);
        continue;
      }
      dirs.set(dirKey, label);
      states.set(stateKey, label);
    }
    inboxes.push({ name, label, cfg, problem });
  }
  return { inboxes, errors };
}

/**
 * Один проход по каталогу.
 *
 * `entries` — файлы корня: `{ name, isFile, size, mtimeMs }`. Файл годен к
 * открытию, когда его размер и mtime не менялись `settleMs` — аналог
 * awaitWriteFinish: syncthing пишет во временный файл и переименовывает, но
 * полагаться на это нечего, а цена ожидания — пара секунд.
 *
 * `processed` — имя → когда открыт; `busy` — имена, уже стоящие в очереди;
 * `reported` — кому уже написали «пропущен», чтобы строка не повторялась на
 * каждом проходе. Ответ — новые `seen` и `reported`, исходные не трогаются.
 */
function planInboxTick({ entries = [], now, seen = new Map(), processed = {}, busy = new Set(), reported = new Set(), settleMs = 2000 }) {
  const nextSeen = new Map();
  const nextReported = new Set();
  const ready = [];
  const skipped = [];
  const present = new Set();
  for (const e of entries) {
    if (!e || !e.isFile || isSyncthingTemp(e.name)) continue;
    present.add(e.name);
    const reason = inboxSkipReason(e.name)
      ?? (Object.hasOwn(processed, e.name) ? 'already opened' : null);
    if (reason) {
      nextReported.add(e.name);
      if (!reported.has(e.name)) skipped.push({ name: e.name, reason });
      continue;
    }
    if (busy.has(e.name)) continue;
    const prev = seen.get(e.name);
    const same = prev && prev.size === e.size && prev.mtimeMs === e.mtimeMs;
    const since = same ? prev.since : now;
    nextSeen.set(e.name, { size: e.size, mtimeMs: e.mtimeMs, since });
    if (same && now - since >= settleMs) ready.push(e.name);
  }
  // `nextReported` собран только из лежащих сейчас файлов: пропавший забывает
  // и отметку «уже сказали» — появись он снова, скажем снова.
  ready.sort();
  return { ready, skipped, seen: nextSeen, reported: nextReported, present };
}

// Отметка об открытом файле живёт после его исчезновения ещё сутки: каталог,
// прочитанный пустым по ошибке, не должен стереть память и открыть всё заново.
const PROCESSED_KEEP_MS = 24 * 60 * 60 * 1000;

/** Забыть открытые файлы, которых давно нет в каталоге: скрипт унёс их в processed/. */
function pruneProcessed(processed = {}, present = new Set(), now, keepMs = PROCESSED_KEEP_MS) {
  const out = {};
  for (const [name, at] of Object.entries(processed)) {
    if (present.has(name) || !(now - at > keepMs)) out[name] = at;
  }
  return out;
}

/**
 * Разбор файла состояния; битый или чужой — пустая память, а не отказ.
 * `sessions` (файл → выданное имя сессии) появился позже `processed`: у
 * старого файла его нет, и это не повод забыть открытые.
 */
function parseInboxState(text) {
  try {
    const data = JSON.parse(text);
    const processed = {};
    if (data && typeof data.processed === 'object' && data.processed) {
      for (const [name, at] of Object.entries(data.processed)) {
        if (Number.isFinite(at)) processed[name] = at;
      }
    }
    const raw = data && typeof data.sessions === 'object' && data.sessions ? data.sessions : {};
    const retried = data && typeof data.retried === 'object' && data.retried ? data.retried : {};
    const state = { processed, sessions: keepSessionsOf(raw, processed) };
    // Ключа `retried` у состояния без повторов нет — как у файла прежней версии.
    const kept = keepRetriedOf(retried, processed);
    if (Object.keys(kept).length) state.retried = kept;
    return state;
  } catch {
    return { processed: {}, sessions: {} };
  }
}

/**
 * `retried` пишется, только когда не пуст: файл без повторов байт в байт тот
 * же, что писала прошлая версия, и откат на неё ничего не теряет.
 */
function serializeInboxState({ processed = {}, sessions = {}, retried = {} } = {}) {
  const data = { version: STATE_VERSION, processed, sessions };
  if (Object.keys(retried ?? {}).length) data.retried = retried;
  return `${JSON.stringify(data, null, 2)}\n`;
}

// Повтор потерянного окна (решение 6a): файл всё ещё в корне через 10 минут
// после открытия — скрипт или команда на той стороне его так и не унесли в
// processed/, то есть окно не поднялось (случай 08.11: «marked as opened, not
// retried»). Сутки сверху — отметка живёт ровно столько же, сколько память о
// файле после его исчезновения (`PROCESSED_KEEP_MS`): месячный застрявший файл
// повтором не открывается.
const RETRY_AFTER_MS = 10 * 60 * 1000;
const RETRY_MAX_AGE_MS = PROCESSED_KEEP_MS;

/**
 * Файлы, которым пора повторить запуск: открыты от `afterMs` до `maxAgeMs`
 * назад, до сих пор лежат в корне (`present`), не стоят в очереди (`busy`),
 * повтора ещё не было (`retried`) и выданное имя сессии известно (`sessions`):
 * без него нечем проверить, жива ли сессия. Один раз на файл — отметку
 * ставит зовущий.
 */
function planInboxRetry({
  processed = {}, sessions = {}, retried = {}, present = new Set(), busy = new Set(), now,
  afterMs = RETRY_AFTER_MS, maxAgeMs = RETRY_MAX_AGE_MS,
}) {
  const due = [];
  for (const [name, at] of Object.entries(processed)) {
    if (!present.has(name) || busy.has(name) || Object.hasOwn(retried, name)) continue;
    if (typeof sessions[name] !== 'string' || !sessions[name]) continue;
    const age = now - at;
    if (age >= afterMs && age <= maxAgeMs) due.push(name);
  }
  return due.sort();
}

export {
  inboxSkipReason,
  isSyncthingTemp,
  inboxSessionName,
  inboxSessionNameFor,
  inboxTemplateFor,
  inboxSkillFor,
  taskIdFromText,
  parseInboxFileName,
  uniqueSessionName,
  keepSessionsOf,
  keepRetriedOf,
  inboxRemoteFile,
  normalizeInboxConfig,
  inboxStatePathNextTo,
  sessionPrefixFor,
  legacyTelegramInboxWarning,
  resolveInboxes,
  planInboxTick,
  pruneProcessed,
  parseInboxState,
  serializeInboxState,
  planInboxRetry,
  PROCESSED_KEEP_MS,
  RETRY_AFTER_MS,
  RETRY_MAX_AGE_MS,
};
