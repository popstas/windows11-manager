/**
 * Какие поля YAML-конфига показывает и правит вкладка Claude в окне настроек.
 *
 * Список один на обе стороны просьбы: `claude-wt config get` отдаёт ровно эти
 * ключи, `set` ровно эти же принимает и всё остальное отвергает. Форма (HTML)
 * знает их по тем же именам — на её стороне список повторён разметкой, и
 * разъехаться списки не могут молча: неизвестный ключ на записи — отказ с
 * именем ключа, а не тихо проигнорированное поле.
 *
 * Сюда попали только скаляры. Структуры под `claudeWt` (`projects`,
 * `terminals`, `terminalExecutables`, `launch`, `launchNew`, `launchInbox`,
 * `restore`, `snapshots`) формой не выражаются без отдельного редактора и
 * остаются в YAML, в том числе `inboxes` (telegram, почта и прочие
 * входящие); `tileZones`, `defaultZones` и `headZones` — у каждого своё
 * текстовое поле и своя команда (`tile-zones-commands.js`,
 * `default-zones-commands.js`, `head-zones-commands.js`).
 *
 * Умолчания продублированы здесь не как источник правды, а как подпись поля:
 * работают они в `CLAUDE_WT_DEFAULTS` (`src/claude-wt/daemon-helpers.js`) и в
 * `createHaExport` (`src/claude-wt/ha/export.js`), а форма показывает их
 * плейсхолдером пустого поля. Тест сверяет обе стороны, чтобы подпись не
 * начала врать после правки умолчания.
 */

import { CHILD_PLACEMENTS } from '../claude-wt/head-zones-helpers.js';
import { HEAD_MODES } from '../claude-wt/window-icons-helpers.js';
import { CACHE_RED_MIN, MAX_CACHE_RED_MIN } from '../claude-wt/cache-red-helpers.js';
import { COMPACT_STALE_MINUTES } from '../claude-wt/dashboard/dimmed.js';

/** Порядок сортировки слотов панели — тот же список, что у `normalizeSort`. */
const SESSIONS_SORT_MODES = ['cost', 'oldest', 'newest', 'recent', 'name'];

const CLAUDE_CONFIG_FIELDS = [
  // Демон
  { name: 'claudeWt.enabled', section: 'claudeWt', key: 'enabled', type: 'boolean', default: true },
  { name: 'claudeWt.interval', section: 'claudeWt', key: 'interval', type: 'number', default: 1000 },
  { name: 'claudeWt.stableTicks', section: 'claudeWt', key: 'stableTicks', type: 'number', default: 2 },
  { name: 'claudeWt.focusSettleMs', section: 'claudeWt', key: 'focusSettleMs', type: 'number', default: 0 },
  { name: 'claudeWt.desktop', section: 'claudeWt', key: 'desktop', type: 'boolean', default: true },
  { name: 'claudeWt.debug', section: 'claudeWt', key: 'debug', type: 'boolean', default: false },
  { name: 'claudeWt.inboxBackground', section: 'claudeWt', key: 'inboxBackground', type: 'boolean', default: true },
  { name: 'claudeWt.backgroundHiddenStart', section: 'claudeWt', key: 'backgroundHiddenStart', type: 'boolean', default: true },

  // Файлы и терминал
  { name: 'claudeWt.sessionsFile', section: 'claudeWt', key: 'sessionsFile', type: 'string', default: '' },
  { name: 'claudeWt.statePath', section: 'claudeWt', key: 'statePath', type: 'string', default: '' },
  { name: 'claudeWt.windowsFile', section: 'claudeWt', key: 'windowsFile', type: 'string', default: '' },
  { name: 'claudeWt.progressDir', section: 'claudeWt', key: 'progressDir', type: 'string', default: '' },
  { name: 'claudeWt.terminal', section: 'claudeWt', key: 'terminal', type: 'string', default: 'wt' },
  { name: 'claudeWt.profile', section: 'claudeWt', key: 'profile', type: 'string', default: '' },

  // Окна детей head-сессии: как ставить ребёнка без явной зоны. Сами зоны
  // (`headZones`) — своё поле формы, см. head-zones-commands.js.
  {
    name: 'claudeWt.childPlacement',
    section: 'claudeWt',
    key: 'childPlacement',
    type: 'string',
    default: 'stack',
    choices: CHILD_PLACEMENTS,
  },

  // Красные карточки доски и дашборда: минуты до остывания кеша промпта.
  {
    name: 'claudeWt.cacheRedMin',
    section: 'claudeWt',
    key: 'cacheRedMin',
    type: 'number',
    default: CACHE_RED_MIN,
    min: 0,
    max: MAX_CACHE_RED_MIN,
  },

  // Дашборд агентов гасит сжатую и не продолженную сессию раньше обычного.
  // `staleHours` того же блока на форме нет — он правится в YAML.
  {
    name: 'claudeWt.dashboard.compactStaleMinutes',
    section: 'claudeWt.dashboard',
    key: 'compactStaleMinutes',
    type: 'number',
    default: COMPACT_STALE_MINUTES,
    min: 1,
    createSection: true,
  },

  // Иконки окон claude (src/mqtt/window-icons.js). Блок из одного ключа
  // осмыслен, поэтому патчер может его создать (`createSection`). Иконки
  // проектов — у проектов (`projects[].icon`), их правит отдельный ключ
  // записи `projectIcons` (claude-config-commands.js).
  { name: 'claudeWt.windowIcons.enabled', section: 'claudeWt.windowIcons', key: 'enabled', type: 'boolean', default: true, createSection: true },
  { name: 'claudeWt.windowIcons.head', section: 'claudeWt.windowIcons', key: 'head', type: 'string', default: '', createSection: true },
  // Как окну head показывать значок head: в углу кнопки на панели задач
  // поверх иконки проекта (решение Стаса 16.11) или вместо иконки, как раньше.
  {
    name: 'claudeWt.windowIcons.headMode',
    section: 'claudeWt.windowIcons',
    key: 'headMode',
    type: 'string',
    default: 'badge',
    choices: HEAD_MODES,
    createSection: true,
  },

  // Озвучка вопросов (src/commands/say-commands.js). Голоса запасного синтеза
  // SAPI — цепочка имён через запятую, первое установленное (подстрокой) побеждает.
  { name: 'claudeWt.say.enabled', section: 'claudeWt.say', key: 'enabled', type: 'boolean', default: true, createSection: true },
  { name: 'claudeWt.say.ruVoices', section: 'claudeWt.say', key: 'ruVoices', type: 'string', default: 'Irina', createSection: true },
  { name: 'claudeWt.say.enVoices', section: 'claudeWt.say', key: 'enVoices', type: 'string', default: 'Zira', createSection: true },

  // Слоты сессий на панели openHASP. Живут в корневом `homeassistant`, но по
  // смыслу это настройки claude-wt — потому и стоят на этой вкладке.
  { name: 'homeassistant.slots', section: 'homeassistant', key: 'slots', type: 'number', default: 10 },
  { name: 'homeassistant.interval', section: 'homeassistant', key: 'interval', type: 'number', default: 15 },
  { name: 'homeassistant.openOnly', section: 'homeassistant', key: 'openOnly', type: 'boolean', default: true },
  {
    name: 'homeassistant.sessionsSort',
    section: 'homeassistant',
    key: 'sessionsSort',
    type: 'string',
    default: 'recent',
    choices: SESSIONS_SORT_MODES,
  },

  // Нажатие слота доски StreamDock. `needsSection`: сам блок `streamdock`
  // включает доску, поэтому форма его не создаёт.
  {
    name: 'streamdock.slotOpens',
    section: 'streamdock',
    key: 'slotOpens',
    type: 'string',
    default: 'window',
    choices: ['window', 'answer'],
    needsSection: true,
  },
];

const FIELDS_BY_NAME = new Map(CLAUDE_CONFIG_FIELDS.map((f) => [f.name, f]));

/**
 * Проверить и привести значение одного поля к тому, что уйдёт в YAML.
 *
 * `null` — «убрать ключ, вернуть умолчание»: пустое поле формы приезжает
 * именно так. Возвращается `undefined`, потому что этим патчер обозначает
 * удаление.
 *
 * Числа приезжают из формы строкой — приводятся здесь, и мусор («12abc»,
 * дробное там, где считаются тики) отвергается с именем поля: молча записанный
 * NaN сломал бы демон на следующем запуске, а причину пришлось бы искать в
 * конфиге глазами.
 */
function coerceFieldValue(name, raw) {
  const field = FIELDS_BY_NAME.get(name);
  if (!field) throw new Error(`неизвестное поле конфига: ${name}`);
  if (raw === null || raw === undefined) return undefined;

  if (field.type === 'boolean') {
    if (typeof raw !== 'boolean') throw new Error(`${name}: ожидается true или false, пришло ${JSON.stringify(raw)}`);
    return raw;
  }

  if (field.type === 'number') {
    const text = String(raw).trim();
    if (!text) return undefined;
    if (!/^-?\d+$/.test(text)) {
      throw new Error(`${name}: ожидается целое число, пришло "${text}"`);
    }
    const n = Number(text);
    if (n < (field.min ?? -Infinity) || n > (field.max ?? Infinity)) {
      const range = field.max === undefined ? `не меньше ${field.min}` : `от ${field.min} до ${field.max}`;
      throw new Error(`${name}: ожидается ${range}, пришло ${text}`);
    }
    return n;
  }

  const text = String(raw);
  if (/\r|\n/.test(text)) throw new Error(`${name}: перевод строки в значении не допускается`);
  // Пустая строка — это очищенное поле, то есть просьба вернуть умолчание, а
  // не записать «» в конфиг (см. шапку config-scalar-patch.js).
  if (!text.trim()) return undefined;
  if (field.choices && !field.choices.includes(text.trim())) {
    throw new Error(`${name}: ожидается одно из ${field.choices.join(' | ')}, пришло "${text.trim()}"`);
  }
  return text.trim();
}

export { CLAUDE_CONFIG_FIELDS, FIELDS_BY_NAME, SESSIONS_SORT_MODES, coerceFieldValue };
