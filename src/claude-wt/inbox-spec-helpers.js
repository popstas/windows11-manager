/**
 * Параметры входящего файла для `claude-wt inbox open` (ccfzf, pc-virt): один
 * base64-JSON, spec v1. Без I/O.
 *
 * Контракт — единственная связь между менеджером и командой, он же в ADR
 * `docs/adr/0002-inbox-open.md`. Менеджер шлёт ПОЛНЫЙ набор полей (умолчания
 * подставляет он), команда неизвестные поля игнорирует, `v` не 1 — отказ.
 *
 *   v               1
 *   inbox           имя inbox'а, для строки лога `[<inbox>]`
 *   file            путь относительно cwd, `/`, `<fileDir>/<имя>.md`
 *   name            имя сессии как в `claude -n` (уже уникальное)
 *   canonicalName   то же имя без суффикса -2/-3; `''` — не проверять (для `once`)
 *   skill           скилл без `/`, уже выбранный менеджером (`skillByUser` учтён)
 *   once            один раз на ключ файла, дубль — в duplicatesDir
 *   processedDir    одно имя каталога рядом с файлом, умолчание `processed`
 *   duplicatesDir   то же, умолчание `duplicates`
 *   log             путь лога на pc-virt: абсолютный или `~/…`
 *   retry           необязательное: `true` только у повторного запуска потерянного
 *                   окна; команда тогда не открывает файл, которого нет в корне
 *                   (унесён в processed/). У первого запуска поля нет
 *   sessionId       необязательное: UUID для `claude --session-id`, только у
 *                   скрытого запуска (`background`) — по нему ставится отметка
 */
// Управляющие: C0, DEL и C1 (0x00-0x1f, 0x7f-0x9f). У общего hasControlChar
// только C0, а команда на той стороне отказала бы и остальным уже после того,
// как менеджер записал файл открытым.
const hasControlChar = v => [...String(v)].some((ch) => {
  const c = ch.charCodeAt(0);
  return c < 0x20 || (c >= 0x7f && c <= 0x9f);
});


const INBOX_SPEC_VERSION = 1;
const DEFAULT_PROCESSED_DIR = 'processed';
const DEFAULT_DUPLICATES_DIR = 'duplicates';
const DEFAULT_INBOX_LOG = '~/log/inbox.log';

// Те же символы, что UNSAFE_NAME в telegram-inbox-helpers.js: в base64 их нет,
// но имя потом попадает в `claude -n` и в строку лога на той стороне.
const UNSAFE = /[;"'`$\\]/;

/** Скилл: без пробелов, `/` и опасных символов; `plugin:skill` допустим. */
const SKILL_NAME = /^[A-Za-z0-9][A-Za-z0-9_.:-]*$/;

/** Скилл годится для spec. */
function isSkillName(v) {
  return typeof v === 'string' && SKILL_NAME.test(v);
}

/** Одно имя каталога: без `/`, `\`, `.`, `..`, опасных и управляющих символов. */
function isDirName(v) {
  return typeof v === 'string' && v !== '' && v !== '.' && v !== '..' && !v.startsWith('-')
    && !v.includes('/') && !UNSAFE.test(v) && !hasControlChar(v) && !/\s$|^\s/.test(v);
}

/**
 * `fileDir` — каталог файла относительно cwd той стороны: относительный, без
 * `..`, `.`, пустых звеньев, абсолютного пути и опасных символов (пустая
 * строка здесь проходит — «задан ли», решает конфиг). Команда проверяет
 * `file` сама и отказала бы каждому запуску, а менеджер к тому времени уже
 * записал бы файл открытым.
 */
function isFileDir(v) {
  if (typeof v !== 'string') return false;
  const dir = v.replace(/\\/g, '/');
  if (!dir) return true;
  if (dir.startsWith('/') || /^[A-Za-z]:/.test(dir) || dir.startsWith('~')) return false;
  if (UNSAFE.test(dir) || hasControlChar(dir)) return false;
  // Пустое звено (`a//b`) и `.` команда на той стороне тоже не примет.
  const parts = dir.replace(/\/+$/, '').split('/');
  return !parts.some(part => part === '..' || part === '.' || part === '');
}

/** Лог: абсолютный путь или `~/…`, без управляющих символов. */
function isLogPath(v) {
  return typeof v === 'string' && (v.startsWith('/') || v.startsWith('~/')) && !hasControlChar(v) && !/["'`$\\;]/.test(v);
}

/**
 * Собрать spec. Пустые `processedDir`/`duplicatesDir`/`log` — умолчания; `retry` попадает в spec только как `true`, `sessionId` — только непустой.
 * Не проверяет значения: это делает конфиг (`normalizeInboxConfig`) и команда.
 */
function buildInboxSpec({
  inbox, file, name, canonicalName = '', skill, once = false, processedDir, duplicatesDir, log, retry = false, sessionId,
} = {}) {
  const spec = {
    v: INBOX_SPEC_VERSION,
    inbox: String(inbox ?? ''),
    file: String(file ?? ''),
    name: String(name ?? ''),
    canonicalName: String(canonicalName ?? ''),
    skill: String(skill ?? ''),
    once: once === true,
    processedDir: processedDir || DEFAULT_PROCESSED_DIR,
    duplicatesDir: duplicatesDir || DEFAULT_DUPLICATES_DIR,
    log: log || DEFAULT_INBOX_LOG,
  };
  if (retry === true) spec.retry = true;
  if (sessionId) spec.sessionId = sessionId;
  return spec;
}

/** Стандартный base64 (с паддингом) от JSON в utf8: в алфавите нет кавычек, `;` и `$`. */
function encodeInboxSpec(spec) {
  return Buffer.from(JSON.stringify(spec), 'utf8').toString('base64');
}

/** Обратное — для тестов и отладки. Битый ввод бросает. */
function decodeInboxSpec(b64) {
  return JSON.parse(Buffer.from(String(b64), 'base64').toString('utf8'));
}

export {
  hasControlChar,
  INBOX_SPEC_VERSION,
  DEFAULT_PROCESSED_DIR,
  DEFAULT_DUPLICATES_DIR,
  DEFAULT_INBOX_LOG,
  isSkillName,
  isDirName,
  isFileDir,
  isLogPath,
  buildInboxSpec,
  encodeInboxSpec,
  decodeInboxSpec,
};
