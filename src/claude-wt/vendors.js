/**
 * Таблица агентов в окнах сессий: всё, чем агенты отличаются, — поля записи.
 *
 * Зачем: раньше знание об агенте жило ветками по строке `vendor` по всему
 * `claude-wt`, новые функции делались не для всех, и места расходились.
 * Новый агент — одна запись здесь и его разборщик поля ввода.
 *
 * `id` — значение `vendor` из `ccfzf --state` (`'codex'`, `'agy'`); у Claude на
 * проводе поле пустое или его нет, внутри он `'claude'`. `null` / `false` в
 * поле — «агент этого не поддерживает»; пропущенных ключей нет, это проверяет
 * `vendors.test.js`. Чужой `vendor` (ccfzf новее менеджера) получает запись
 * `UNKNOWN`: он не Claude и не Codex.
 *
 * Зеркальные таблицы есть в ccfzf-picker (`frontend-src/vendors.js`) и в ccfzf
 * (`cli/lib/agents.mjs` и `AGENTS` в скрипте `ccfzf`): провод (`id`, маршрут,
 * команда, флаг ccfzf) меняется вместе с ними.
 *
 * Поля записи:
 * - `name` — имя для людей;
 * - `haPrefix` — префикс строки на панели Home Assistant;
 * - `turnSource` — `progress.source` хода с вопросами;
 * - `strict` — строгая проверка поля ввода: метки ответов ищутся только над
 *   полем, перед печатью сверяются панель и pid;
 * - `inputBox` — разборщик поля ввода WezTerm `(screen) => {text, visibleText,
 *   output} | null`;
 * - `landedOpaque` — проверка вставки, когда полный текст скрыт (свёрнутая
 *   плашка или прокрутка): `(visibleText, text) => boolean` или `null`;
 * - `validTurn` — согласованность хода этого агента;
 * - `guardTurnId` — ключ reply-guard;
 * - `dialog` — диалог разрешения отвечается с доски;
 * - `openNew` — как открыть нового агента в каталоге;
 * - `bellMail` — поддерживает приглушение писем;
 * - `resumableAnswer` — закрытой сессии можно ответить из Answer (подъём свёрнутой с первым сообщением);
 * - `compactFirst` — поддерживает compact перед отправкой промпта в Answer;
 * - `dumpMerge` — что брать из дампа ccfzf: `'context'` — только контекст
 *   (состояние даёт хук), `'rollout'` — состояние, вопросы Plan mode сливаются с
 *   хуком, `'state'` — состояние как есть.
 *
 * Чистый модуль, без I/O.
 */
import { claudeInputBox, codexInputBox, agyInputBox } from './wezterm-screen.js';

const RECORD_KEYS = [
  'id', 'name', 'haPrefix', 'turnSource', 'strict', 'inputBox', 'landedOpaque',
  'validTurn', 'guardTurnId', 'dialog', 'openNew', 'bellMail', 'resumableAnswer', 'compactFirst', 'dumpMerge',
];

const hasTurnId = (p) => typeof p.turnId === 'string' && Boolean(p.turnId);

const VENDORS = Object.freeze({
  claude: Object.freeze({
    id: 'claude',
    name: 'Claude',
    haPrefix: null,
    turnSource: null,
    strict: false,
    // У поля Claude нет отдельных «видимого текста» и «вывода над полем».
    inputBox: (screen) => {
      const text = claudeInputBox(screen);
      return text === null ? null : { text, visibleText: text };
    },
    landedOpaque: null,
    validTurn: () => true,
    guardTurnId: null,
    dialog: true,
    openNew: null,
    bellMail: false,
    resumableAnswer: true,
    compactFirst: true,
    dumpMerge: 'context',
  }),
  codex: Object.freeze({
    id: 'codex',
    name: 'Codex',
    haPrefix: 'cx:',
    turnSource: 'codex-choices',
    strict: true,
    inputBox: codexInputBox,
    landedOpaque: (visibleText, text) => {
      const m = /^\[Pasted Content (\d+) chars\]$/u.exec(String(visibleText ?? ''));
      if (!m) return false;
      const n = Number(m[1]);
      const s = String(text ?? '');
      return n > 0 && (n === [...s].length || n === s.length);
    },
    validTurn: (p) => p.state === 'active' || (hasTurnId(p) && (!p.choices || p.choices.id === p.turnId)),
    guardTurnId: (ask) => ask?.turnId,
    dialog: false,
    openNew: Object.freeze({ launchKey: 'launchCodex', ccfzfFlag: '--codex-new' }),
    bellMail: true,
    resumableAnswer: true,
    compactFirst: true,
    dumpMerge: 'rollout',
  }),
  agy: Object.freeze({
    id: 'agy',
    name: 'Antigravity',
    haPrefix: 'ag:',
    turnSource: 'agy',
    strict: true,
    inputBox: agyInputBox,
    landedOpaque: (visibleText, text) => {
      const m = /^\[Pasted text #\d+ \+(\d+) lines\]$/u.exec(String(visibleText ?? ''));
      if (m) {
        const lines = (String(text ?? '').match(/\n/g) ?? []).length + 1;
        return lines >= 3 && Number(m[1]) === lines;
      }
      const tail = String(visibleText ?? '').replace(/\s/gu, '');
      const want = String(text ?? '').replace(/\s/gu, '');
      return tail.length >= 10 && want.length > tail.length && want.endsWith(tail);
    },
    // У agy ход без вопросов может идти без turnId.
    validTurn: (p) => !p.choices || (hasTurnId(p) && p.choices.id === p.turnId),
    guardTurnId: (ask) => ask?.turnId || `idle:${ask?.turnAt || 0}`,
    dialog: false,
    openNew: Object.freeze({ launchKey: 'launchAgy', ccfzfFlag: '--agy-new' }),
    bellMail: false,
    resumableAnswer: true,
    compactFirst: true,
    dumpMerge: 'state',
  }),
});

const UNKNOWN = Object.freeze({
  id: 'unknown',
  name: 'unknown',
  haPrefix: null,
  turnSource: null,
  strict: true,
  // Поля ввода нет — ответы и печать с доски для такой сессии невозможны.
  inputBox: null,
  landedOpaque: null,
  validTurn: () => true,
  guardTurnId: null,
  dialog: false,
  openNew: null,
  bellMail: false,
  resumableAnswer: false,
  compactFirst: false,
  dumpMerge: 'state',
});

/** Значение `vendor` с провода → запись; чужой агент — `UNKNOWN` с его `id` (для журнала). */
function vendorOf(raw) {
  if (raw === undefined || raw === null || raw === '') return VENDORS.claude;
  if (Object.hasOwn(VENDORS, raw)) return VENDORS[raw];
  return Object.freeze({ ...UNKNOWN, id: String(raw), name: String(raw) });
}

/** Запись агента, чей ход с вопросами помечен этим `progress.source`. */
const recordForSource = (source) => Object.values(VENDORS).find((r) => r.turnSource !== null && r.turnSource === source) ?? null;

const isTurnSource = (source) => recordForSource(source) !== null;

const isStrictVendor = (vendor) => vendorOf(vendor).strict;

/** Ключ reply-guard хода сессии; у Claude и неизвестного агента — `null`. */
const guardTurnIdOf = (found) => vendorOf(found?.vendor).guardTurnId?.(found) ?? null;

const openNewVendors = () => Object.values(VENDORS).filter((r) => r.openNew !== null);

const newCommandName = (rec) => `claude-${rec.id}-new`;

const newRoute = (rec) => `/claude-wt/${rec.id}-new`;

export {
  RECORD_KEYS, VENDORS, UNKNOWN, vendorOf, recordForSource, isTurnSource, isStrictVendor,
  guardTurnIdOf, openNewVendors, newCommandName, newRoute,
};
