/**
 * Разбор экрана и панели WezTerm. Чистые функции, без I/O.
 *
 * `normTitle`, `titleMatches`, `pickPane`, `plainScreen`, `inputBox` — копии из
 * `ccfzf/cli/lib/type.mjs` (их тесты — из `tests/cli/session-type.test.mjs`
 * там же). Если изменится экран Claude Code, править надо обе копии.
 */

// Заголовок панели — `<глиф> <имя>` (`✳ demo`), внутри zellij —
// `<сессия zellij> | <глиф> <имя>`. Снимается приставка (одно слово, поэтому
// «Some App | thing» остаётся целым), затем всё до первой буквы, цифры, точки,
// `_` или `-`.
const ZELLIJ_PREFIX = /^[^\s|]+ \| /u;
const normTitle = (t) => String(t ?? '').trim().replace(ZELLIJ_PREFIX, '').replace(/^[^\p{L}\p{N}._-]+/u, '').trim();

function titleMatches(paneTitle, names) {
  const t = normTitle(paneTitle);
  return Boolean(t) && names.map(normTitle).filter(Boolean).includes(t);
}

// Панели из `wezterm cli list --format json`. Окно claude-wt — одна панель.
function pickPane(listJson, names) {
  let list;
  try { list = JSON.parse(listJson); } catch { return { error: 'wezterm cli list: bad JSON' }; }
  if (!Array.isArray(list) || !list.length) return { error: 'wezterm window has no panes' };
  if (list.length > 1) return { error: `wezterm window has ${list.length} panes; only a single-pane window is typed into` };
  const p = list[0];
  if (!Number.isInteger(p?.pane_id)) return { error: 'wezterm cli list: no pane_id' };
  if (!titleMatches(p.title, names)) {
    return { error: `pane title "${p.title ?? ''}" is not the child (${names.filter(Boolean).join(' / ')}): wrong window` };
  }
  return { pane: p.pane_id, title: p.title };
}

// Верхняя линия несёт имя сессии справа: `──── .demo ─`.
const RULE = /^\s*─{8,}(?:\s+\S.*\s+─+)?\s*$/;
const PROMPT = /^\s*❯[\s\u00a0]?/;

// Экран из `get-text --escapes` → простой текст без бледного (SGR 2, faint).
// Бледным Claude Code рисует в пустом поле подсказку следующего промпта и
// заглушку: на простом экране их не отличить от набранного. Остальные
// escape-последовательности (цвета, OSC 8 ссылок, выбор набора символов)
// просто снимаются.
function plainScreen(raw) {
  const s = String(raw ?? '');
  let out = '';
  let faint = false;
  for (let i = 0; i < s.length;) {
    const c = s[i];
    if (c !== '\u001b') {
      if (!faint || c === '\n' || c === '\r') out += c;
      i += 1;
      continue;
    }
    const n = s[i + 1];
    if (n === '[') {
      let j = i + 2;
      while (j < s.length && !/[@-~]/.test(s[j])) j += 1;
      if (s[j] === 'm') {
        const params = s.slice(i + 2, j).split(';');
        for (let k = 0; k < params.length; k++) {
          const v = params[k].split(':')[0];
          // 38/48/58 — цвет: `;5;n` или `;2;r;g;b`, их «2» и «5» — не атрибуты.
          if ((v === '38' || v === '48' || v === '58') && !params[k].includes(':')) {
            k += params[k + 1] === '5' ? 2 : params[k + 1] === '2' ? 4 : 0;
          } else if (v === '' || v === '0' || v === '22') faint = false;
          else if (v === '2') faint = true;
        }
      }
      i = j + 1;
    } else if (n === ']') {
      let j = i + 2;
      while (j < s.length && s[j] !== '\u0007' && !(s[j] === '\u001b' && s[j + 1] === '\\')) j += 1;
      i = s[j] === '\u0007' ? j + 1 : j + 2;
    } else if (n === '(' || n === ')') {
      i += 3;
    } else {
      i += 2;
    }
  }
  return out;
}

// Поле ввода Claude Code: строка `❯ …` и её продолжения между двумя линиями
// `────`, последняя такая пара на экране. Нет поля — null (на экране диалог).
// Экран — сырой из `get-text --escapes` или уже простой: бледное снимается.
function inputBox(screen) {
  const lines = plainScreen(screen).split(/\r?\n/).map((l) => l.replace(/\r$/, ''));
  for (let end = lines.length - 1; end > 0; end--) {
    if (!RULE.test(lines[end])) continue;
    let start = end - 1;
    while (start >= 0 && !RULE.test(lines[start])) start--;
    if (start < 0) return null;
    const body = lines.slice(start + 1, end);
    if (!body.length || !PROMPT.test(body[0])) { end = start + 1; continue; }
    const text = body.map((l, i) => (i === 0 ? l.replace(PROMPT, '') : l)).join('\n').replace(/\u00a0/g, ' ');
    return text.replace(/\s+$/, '').replace(/^\s+/, '');
  }
  return null;
}

/**
 * Видна ли на экране хоть одна метка ответа (`choices.marks`).
 *
 * Метка — первые буквы и цифры строки ответа, без пробелов и знаков. С экрана
 * оставляется то же самое, через все строки сразу: так находится и строка,
 * которую терминал перенёс. Бледное не считается — это подсказка, а не ответ.
 */
function hasMark(rawScreen, marks) {
  const text = plainScreen(rawScreen).replace(/[^\p{L}\p{N}]+/gu, '');
  return (marks ?? []).some((mark) => Boolean(mark) && text.includes(mark));
}

// Пункт диалога Claude Code: `❯ 1. Yes` (курсор) или `  2. No`. Номер — одна
// цифра: пунктов на доске не больше пяти, а у диалогов их до шести.
const OPTION = /^(\s*)(❯\s+)?(\d)\.\s+(\S.*)$/u;
const RULE_ANY = /^\s*[─╌]{8,}/;
const RULE_SOLID = /^\s*─{8,}/;
// Ниже пунктов у диалога — подвал (`Esc to cancel · …`, `ctrl+g to edit…`) или
// ничего (экран «Review your answers»). Больше строк — это не диалог внизу.
const MAX_FOOTER = 2;
// Под подвалом бывает закрывающая линия, а под ней — место статуслайна: в
// WezTerm на nb так (живой экран AskUserQuestion 04.12), в tmux на pc-virt
// линии нет. Под линией — не больше стольких строк, и ни линий, ни пунктов.
const MAX_BELOW_RULE = 3;
const MAX_OPTIONS = 9;
// Пункты со своим полем ввода: курсор на них — и цифра печатается в поле, а не
// выбирает пункт (замер 03.12). У AskUserQuestion такой пункт стоит прямо
// перед линией, у плана под ним подсказка про shift+tab; после первой буквы
// подпись пункта — уже набранный текст, поэтому место важнее подписи.
const FREE_TEXT = /^(?:\[.\]\s*)?(?:Type something\.?|Tell Claude what to change)$/u;
const FREE_TEXT_HINT = /shift\+tab to approve with this feedback/u;
// Пункт с флажком: AskUserQuestion с multiSelect (`❯ 1. [ ] Красный`, живой
// экран nb 06.12). Цифра там ставит галочку, а отправка — отдельный пункт
// Submit — строкой под пунктами. Отмеченного вида в снимке нет, поэтому
// флажок — любой знак в скобках.
const CHECKBOX = /^\[.\]\s/u;
const SUBMIT = /^\s*Submit\s*$/u;
// Тело диалога в сверке и журнале — не длиннее.
const MAX_BODY = 400;

/** Строки экрана без бледного, `\r` и неразрывных пробелов. */
const screenLines = (screen) => plainScreen(screen).split(/\r?\n/).map((l) => l.replace(/\r$/, '').replace(/\u00a0/g, ' '));

/** Под пунктами — подвал диалога: не больше `MAX_FOOTER` строк, линия, под ней не больше `MAX_BELOW_RULE`. */
function footerOk(below) {
  const closing = below.findIndex((l) => RULE_ANY.test(l));
  const filled = (list) => list.filter((l) => l.trim() !== '');
  const footer = filled(closing === -1 ? below : below.slice(0, closing));
  if (footer.length > MAX_FOOTER || footer.some((l) => OPTION.test(l))) return false;
  if (closing === -1) return true;
  const status = filled(below.slice(closing + 1));
  return status.length <= MAX_BELOW_RULE && !status.some((l) => RULE_ANY.test(l) || OPTION.test(l));
}

/** Разбор строк пункта в колонке номеров `column`: пункт `{ n, text, cursor }` и «строка описания или переноса». */
function optionParsers(column) {
  const asOption = (line) => {
    const m = OPTION.exec(line);
    if (!m) return null;
    const at = m[1].length + (m[2]?.length ?? 0);
    return at === column ? { n: Number(m[3]), text: m[4].trim(), cursor: Boolean(m[2]) } : null;
  };
  const deeper = (line) => line.trim() !== '' && line.length - line.trimStart().length > column;
  return { asOption, deeper };
}

/**
 * Диалог выбора Claude Code внизу экрана (разрешение, план, AskUserQuestion):
 * `{ question, body, options: [{ n, text }], typing, multi }` или `null`. Замер 03.12
 * на 2.1.336 — в спеке `2026-12-03-dock-context-design.md`.
 *
 * Диалог — когда всё сразу: поля ввода на экране нет (`inputBox`); есть строка
 * пункта с курсором `❯ N.`; пункты идут подряд с 1 в одной колонке номеров;
 * ниже них — не больше `MAX_FOOTER` строк подвала, потом может быть одна
 * линия и под ней не больше `MAX_BELOW_RULE` строк. Строки пункта с отступом глубже
 * номера — описание или перенос, в подпись не идут; линия внутри блока
 * пропускается (у AskUserQuestion перед `Chat about this`). Нумерованные строки
 * выше (текст плана, вопрос «1. …» в истории) с курсором не связаны и в блок
 * не входят.
 *
 * `question` — ближайшая непустая строка над пунктами. `body` — строки от
 * сплошной линии над диалогом до пунктов (команда разрешения, вкладки и
 * вопрос AskUserQuestion): по нему отличают два одинаковых «Do you want to
 * proceed?». `typing` — курсор на пункте со своим полем ввода: цифра туда
 * напечатается, нажимать нельзя. `multi` — пункты с флажком (AskUserQuestion с
 * multiSelect): цифра ставит галочку, а не отвечает.
 */
function dialogOptions(screen) {
  if (inputBox(screen) !== null) return null;
  const lines = screenLines(screen);
  let cursor = -1;
  for (let i = lines.length - 1; i >= 0; i--) {
    const m = OPTION.exec(lines[i]);
    if (m && m[2]) { cursor = i; break; }
  }
  if (cursor < 0) return null;
  const head = OPTION.exec(lines[cursor]);
  const column = head[1].length + head[2].length;
  const { asOption, deeper } = optionParsers(column);

  // Вверх от курсора: пункты и их описания.
  let top = cursor - 1;
  while (top >= 0 && (asOption(lines[top]) || deeper(lines[top]))) top -= 1;
  // Вниз: пункты, описания, одна линия перед пунктом.
  let end = cursor + 1;
  for (; end < lines.length; end++) {
    const line = lines[end];
    if (asOption(line) || deeper(line)) continue;
    if (RULE_ANY.test(line) && asOption(lines[end + 1] ?? '')) continue;
    break;
  }
  // Пункты блока с номерами строк: по ним видно, что идёт за пунктом.
  const entries = [];
  for (let i = top + 1; i < end; i++) {
    const option = asOption(lines[i]);
    if (option) entries.push({ ...option, line: i });
  }
  const options = entries.map(({ n, text }) => ({ n, text }));
  if (options.length < 2 || options.length > MAX_OPTIONS) return null;
  if (!options.every((o, i) => o.n === i + 1)) return null;
  if (!footerOk(lines.slice(end))) return null;

  /** Строки описания под пунктом и первая строка после них. */
  const after = (entry) => {
    let i = entry.line + 1;
    const hints = [];
    while (i < end && deeper(lines[i])) hints.push(lines[i++]);
    return { hints, next: lines[i] ?? '' };
  };
  const isFreeText = (entry) => {
    if (FREE_TEXT.test(entry.text)) return true;
    const { hints, next } = after(entry);
    return hints.some((h) => FREE_TEXT_HINT.test(h)) || (RULE_SOLID.test(next) && entry !== entries.at(-1));
  };
  const typing = isFreeText(entries.find((e) => e.line === cursor));

  let question = '';
  let ruleAt = -1;
  for (let i = top; i >= 0; i--) {
    const line = lines[i].trim();
    if (!question && line && !RULE_ANY.test(line)) question = line;
    if (RULE_SOLID.test(lines[i])) { ruleAt = i; break; }
  }
  const body = lines.slice(ruleAt + 1, top + 1).map((l) => l.trim()).filter(Boolean).join('\n').slice(0, MAX_BODY);
  // Флажки у двух и больше пунктов и строка Submit в блоке: подпись «[A] …»
  // у обычного диалога флажком не считается.
  const multi = options.filter((o) => CHECKBOX.test(o.text)).length >= 2
    && lines.slice(top + 1, end).some((l) => SUBMIT.test(l));
  return { question, body, options, typing, multi };
}

/**
 * Низ диалога, верх которого ушёл за край экрана (низкое окно, ADR 0003):
 * `{ partial: true, question: '', body: '', options: [{ n, text }], typing,
 * multi }` или `null`. Зовётся, когда `dialogOptions` диалога не нашёл.
 *
 * Поля ввода нет; от нижней строки пункта вверх — пункты, их описания и линия
 * перед пунктом, и так до края экрана (выше блока — только пустые строки);
 * номера подряд, не обязательно с 1; под пунктами — подвал, как у
 * `dialogOptions`. Курсора может не быть: он на пункте выше края. Что это
 * тот самый вопрос, решает сверка с файлом хука — здесь только разбор.
 * `typing` — курсор виден и стоит на пункте со своим полем ввода.
 */
function partialDialog(screen) {
  if (inputBox(screen) !== null) return null;
  const lines = screenLines(screen);
  let last = lines.length - 1;
  while (last >= 0 && !OPTION.test(lines[last])) last -= 1;
  if (last < 0) return null;
  const m = OPTION.exec(lines[last]);
  const { asOption, deeper } = optionParsers(m[1].length + (m[2]?.length ?? 0));
  const inBlock = (i) => asOption(lines[i]) || deeper(lines[i]) || (RULE_ANY.test(lines[i]) && asOption(lines[i + 1] ?? ''));
  let top = last - 1;
  while (top >= 0 && inBlock(top)) top -= 1;
  if (lines.slice(0, top + 1).some((l) => l.trim() !== '')) return null;
  if (!footerOk(lines.slice(last + 1))) return null;
  const entries = [];
  for (let i = top + 1; i <= last; i++) {
    const option = asOption(lines[i]);
    if (option) entries.push(option);
  }
  if (!entries.every((o, i) => i === 0 || o.n === entries[i - 1].n + 1)) return null;
  const options = entries.map(({ n, text }) => ({ n, text }));
  const typing = entries.some((o) => o.cursor && FREE_TEXT.test(o.text));
  const multi = options.filter((o) => CHECKBOX.test(o.text)).length >= 2
    && lines.slice(top + 1, last + 1).some((l) => SUBMIT.test(l));
  return { partial: true, question: '', body: '', options, typing, multi };
}

export { plainScreen, inputBox, normTitle, pickPane, hasMark, dialogOptions, partialDialog };
