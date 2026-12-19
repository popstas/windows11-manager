/**
 * Разбор экрана и панели WezTerm. Чистые функции, без I/O.
 *
 * `normTitle`, `titleMatches`, `pickPane`, `plainScreen`, `inputBox` — копии из
 * `ccfzf/cli/lib/type.mjs` (их тесты — из `tests/cli/session-type.test.mjs`
 * там же). Если изменится экран Claude Code, править надо обе копии.
 * Codex выбирается только по vendor индекса; его разбор — по снимкам nb.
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
function claudeInputBox(screen) {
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

// Состояние поля ввода: `{ text, visibleText } | null`.
// `null` — поля на экране нет (диалог, copy mode, неизвестный вендор).
// `text: null` — поле есть, но полный текст нельзя проверить (прокрученный `agy`
// или свёрнутый `[Pasted Content N chars]` в `codex`); `visibleText` при этом
// хранит видимый хвост (или `''`, если низ прокручен за `↓ N more lines`).
function inputBoxState(screen, vendor = 'claude') {
  if (vendor === 'codex') {
    const res = codexInputBox(screen);
    return res ? { text: res.text, visibleText: res.visibleText } : null;
  }
  if (vendor === 'agy') {
    const res = agyInputBox(screen);
    return res ? { text: res.text, visibleText: res.visibleText } : null;
  }
  if (vendor !== 'claude') return null;
  const text = claudeInputBox(screen);
  return text === null ? null : { text, visibleText: text };
}

function inputBox(screen, vendor = 'claude') {
  return inputBoxState(screen, vendor)?.text ?? null;
}

// nb get-text --escapes, Codex 2026-12-13: bold ›, faint placeholder,
// two-space continuation indent, bottom rule followed by the shortcuts footer.
// Unlike Claude, collapsed Codex pastes expose no verifiable full text.
function codexInputBox(screen) {
  const raw = String(screen ?? '').split(/\r?\n/);
  const lines = plainScreen(screen).split(/\r?\n/).map((line) => line.replace(/\r$/, ''));
  const rule = (line) => /^─{8,}$/.test(line.trim());
  let end = lines.length - 1;
  while (end >= 0 && !rule(lines[end])) end--;
  if (end < 0) return null;
  const footer = lines.slice(end + 1).filter((line) => line.trim());
  const hints = footer.join(' ');
  const shortcutFooter = /←\s+for agents/u.test(hints) && /\?\s+for shortcuts/u.test(hints);
  // nb live acceptance: typing hides the shortcut hints, while the status
  // template still has model · session · Context N% used below the rule.
  const statusFooter = footer.some((line) => /^\s*\S.*\s·\s+\S.*\s·\s+Context (?:100|[1-9]?\d)% used(?:\s|·|$)/u.test(line));
  if (footer.length > 4 || (!shortcutFooter && !statusFooter)
    || /copy & follow|copy mode/u.test(hints)) return null;
  let start = end - 1;
  while (start >= 0 && !rule(lines[start])) start--;
  if (start < 0 || lines[start].trim().length !== lines[end].trim().length) return null;
  const body = lines.slice(start + 1, end);
  // Require the observed styled prompt, not a quote containing a bare ›.
  // eslint-disable-next-line no-control-regex -- terminal SGR marks the real prompt
  if (!body.length || !/^›(?: |$)/u.test(body[0]) || !/\x1b\[(?:0;)?1m›/u.test(raw[start + 1])) return null;
  if (body.slice(1).some((line) => line.trim() && !line.startsWith('  '))) return null;
  const text = body.map((line, i) => i === 0 ? line.replace(/^› ?/u, '') : line.slice(2)).join('\n').trim();
  return {
    text: /\[Pasted Content \d+ chars\]/u.test(text) ? null : text,
    visibleText: text,
    output: lines.slice(0, start).join('\n'),
  };
}

// Снимает серый placeholder agy (SGR 38;5;246) и faint (SGR 2) из хвоста строки после `>`.
function agyNonPlaceholderText(rawTail) {
  const s = String(rawTail ?? '');
  let out = '';
  let hidden = false;
  for (let i = 0; i < s.length;) {
    const c = s[i];
    if (c !== '\u001b') {
      if (!hidden) out += c;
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
          if (v === '38' && params[k + 1] === '5') {
            hidden = params[k + 2] === '246';
            k += 2;
          } else if ((v === '38' || v === '48' || v === '58') && !params[k].includes(':')) {
            if (v === '38') hidden = false;
            k += params[k + 1] === '5' ? 2 : params[k + 1] === '2' ? 4 : 0;
          } else if (v === '' || v === '0' || v === '39' || v === '22') {
            hidden = false;
          } else if (v === '2') {
            hidden = true;
          }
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
  return out.trim();
}

// nb get-text --escapes, Antigravity CLI (agy) 1.5.30 (2026-12-13):
// рамка `────` (нижняя может нести `ctx N% ──`), приглашение `\x1b[38;5;32m> `
// (без bold: в истории промптов — bold `\x1b[0;1m\x1b[38;5;32m>`), серый placeholder
// `\x1b[38;5;246m`, продолжения с отступом 2 пробела, подвал `<mode> · <model>`.
// Под нижней рамкой может быть блок фоновых задач между двумя `────`, поэтому
// пары рамок просматриваются снизу вверх. Прокрученный ввод (`↑/↓ N more lines`)
// не даёт проверить полный текст и возвращает `{ text: null, output }`.
// eslint-disable-next-line no-control-regex -- terminal SGR marks the real agy prompt
const AGY_PROMPT_RAW = /^(?:\x1b\(B|\x1b\[(?:0|39|49)m)*\x1b\[38;5;32m>(?: |$)/u;
// eslint-disable-next-line no-control-regex -- terminal SGR marks agy scroll indicator
const AGY_SCROLL_RAW = /\x1b\[38;5;246m[↑↓] \d+ more lines/u;
const AGY_TOP_RULE = /^─{8,}$/u;
const AGY_BOTTOM_RULE = /^─{8,}(?:\s+ctx\s+(?:100|[1-9]?\d)%\s+─+)?$/u;
const AGY_BOTTOM_CTX = /\s+ctx\s+(?:100|[1-9]?\d)%\s+─+$/u;
const AGY_MODE_STATUS = /(?:^|\s)(?:plan|auto|accept-edits|ask)\s+·\s+\S/u;
const AGY_MODE_ONLY = /^(?:\? for shortcuts|esc to cancel)?\s+(?:plan|auto|accept-edits|ask)\s*$/u;
// agy 1.6.0 в auto-режиме не печатает префикс `auto ·`: подвал — либо левая
// подсказка + модель, либо `<модель> · <effort>`, либо (для модели с
// фиксированным effort) выровненная вправо модель под рамкой с `ctx N% ──`.
const AGY_HINT_STATUS = /^(?:\? for shortcuts|esc to cancel)\s{2,}\S/u;
const AGY_MODEL_EFFORT = /^\s*[A-Za-z][A-Za-z0-9 ._()/-]*\s+·\s+(?:minimal|low|medium|high|xhigh|max)\s*$/u;
const AGY_RIGHT_MODEL = /^\s{2,}[A-Za-z][A-Za-z0-9 ._-]*$/u;
const AGY_DIALOG_FOOTER = /\b(?:navigate|confirm)\b|\besc cancel\b/iu;
const AGY_FORBIDDEN_MODEL = /\b(?:navigate|confirm|cancel)\b/iu;

function agyFooterOk(footer, bottomRule) {
  if (footer.some((line) => AGY_MODE_STATUS.test(line)
    || AGY_MODE_ONLY.test(line.trim())
    || AGY_HINT_STATUS.test(line.trim())
    || (AGY_MODEL_EFFORT.test(line) && !AGY_FORBIDDEN_MODEL.test(line)))) {
    return true;
  }
  const last = footer.at(-1).trimEnd();
  return AGY_BOTTOM_CTX.test(bottomRule) && AGY_RIGHT_MODEL.test(last) && !AGY_FORBIDDEN_MODEL.test(last);
}

function agyInputBox(screen) {
  const raw = String(screen ?? '').split(/\r?\n/);
  const lines = plainScreen(screen).split(/\r?\n/).map((line) => line.replace(/\r$/, ''));
  for (let end = lines.length - 1; end > 0; end--) {
    const bottomRule = lines[end].trim();
    if (!AGY_BOTTOM_RULE.test(bottomRule)) continue;
    const footer = lines.slice(end + 1).filter((line) => line.trim());
    const hints = footer.join(' ');
    if (!footer.length || footer.length > 10 || /copy & follow|copy mode/u.test(hints) || AGY_DIALOG_FOOTER.test(hints)) return null;
    if (!agyFooterOk(footer, bottomRule)) continue;
    let start = end - 1;
    while (start >= 0 && !AGY_TOP_RULE.test(lines[start].trim()) && !AGY_BOTTOM_RULE.test(lines[start].trim())) start--;
    if (start < 0 || !AGY_TOP_RULE.test(lines[start].trim())) continue;
    if (lines[start].trim().length !== lines[end].trim().length) continue;
    const body = lines.slice(start + 1, end);
    const firstRaw = raw[start + 1] ?? '';
    if (!body.length || !/^>(?: |$)/u.test(body[0]) || !AGY_PROMPT_RAW.test(firstRaw)) {
      end = start + 1;
      continue;
    }
    if (body.slice(1).some((line) => line.trim() && !line.startsWith('  '))) continue;
    const output = lines.slice(0, start).join('\n');
    if (body.length > 1 && (AGY_SCROLL_RAW.test(firstRaw) || AGY_SCROLL_RAW.test(raw[end - 1] ?? ''))) {
      const bottomHidden = AGY_SCROLL_RAW.test(raw[end - 1] ?? '');
      const visibleText = bottomHidden ? '' : body.slice(1).map((line) => line.slice(2)).join('\n').trim();
      return { text: null, visibleText, output };
    }
    if (body.length === 1) {
      const m = AGY_PROMPT_RAW.exec(firstRaw);
      if (agyNonPlaceholderText(firstRaw.slice(m[0].length)) === '') {
        return { text: '', visibleText: '', output };
      }
    }
    const text = body.map((line, i) => (i === 0 ? line.replace(/^> ?/u, '') : line.slice(2))).join('\n').trim();
    return { text, visibleText: text, output };
  }
  return null;
}

// A soft wrap and a typed newline cannot be distinguished from get-text.
// Accept only the exact layout; ambiguous wrapping leaves the draft unsent.
const sameInput = (box, text, vendor = 'claude') => typeof box === 'string'
  && (vendor === 'codex' || vendor === 'agy'
    ? box === String(text).trim()
    : box.replace(/\s/gu, '') === String(text).replace(/\s/gu, ''));

/**
 * Видна ли на экране хоть одна метка ответа (`choices.marks`).
 *
 * Метка — первые буквы и цифры строки ответа, без пробелов и знаков. С экрана
 * оставляется то же самое, через все строки сразу: так находится и строка,
 * которую терминал перенёс. Бледное не считается — это подсказка, а не ответ.
 */
function hasMark(rawScreen, marks, vendor = 'claude') {
  const visible = vendor === 'codex'
    ? codexInputBox(rawScreen)?.output ?? ''
    : vendor === 'agy'
      ? agyInputBox(rawScreen)?.output ?? ''
      : plainScreen(rawScreen);
  const text = visible.replace(/[^\p{L}\p{N}]+/gu, '');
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
// 2.1.340 пишет «Type something else» (снимок nb 09.12).
const FREE_TEXT = /^(?:\[.\]\s*)?(?:Type something(?:\.| else)?|Tell Claude what to change)$/u;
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
  // `↓ 3. Синий` без описания — пункт прокрученного списка, не подвал: целым диалогом это не считается.
  if (footer.length > MAX_FOOTER || footer.some((l) => OPTION.test(l) || SCROLL_OPTION.test(l))) return false;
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
  let question = '';
  let ruleAt = -1;
  for (let i = top; i >= 0; i--) {
    const line = lines[i].trim();
    if (!question && line && !RULE_ANY.test(line)) question = line;
    if (RULE_SOLID.test(lines[i])) { ruleAt = i; break; }
  }
  const body = lines.slice(ruleAt + 1, top + 1).map((l) => l.trim()).filter(Boolean).join('\n').slice(0, MAX_BODY);

  // В 2.1.340 у AskUserQuestion (`Ask · <header>`) пункт со своим полем —
  // последний, без линии под ним, а набранный черновик заменяет его подпись.
  const askLast = (entry) => ASK_HEADER.test(body.split('\n')[0]) && entry === entries.at(-1);
  const isFreeText = (entry) => {
    if (FREE_TEXT.test(entry.text) || askLast(entry)) return true;
    const { hints, next } = after(entry);
    return hints.some((h) => FREE_TEXT_HINT.test(h)) || (RULE_SOLID.test(next) && entry !== entries.at(-1));
  };
  const typing = isFreeText(entries.find((e) => e.line === cursor));
  // Флажки у двух и больше пунктов и строка Submit в блоке: подпись «[A] …»
  // у обычного диалога флажком не считается.
  const multi = options.filter((o) => CHECKBOX.test(o.text)).length >= 2
    && lines.slice(top + 1, end).some((l) => SUBMIT.test(l));
  return { question, body, options, typing, multi };
}

// Строка пункта в прокрученном списке: в колонке курсора — `❯`, `↓` (ниже
// есть ещё пункты) или `↑` (выше есть), иначе пробелы. Живые снимки nb 06.12
// (multiSelect, 2.1.336) и 09.12 (одиночный выбор, 2.1.340).
// Заголовок вкладки AskUserQuestion над вопросом: «Ask · <header>» (2.1.340).
const ASK_HEADER = /^Ask · (.+)$/u;
// Подвал диалога выбора: «↑/↓ to navigate · Enter to select · Esc to cancel» (2.1.340), порядок частей бывает другим.
const SELECT_FOOTER = /Enter to select.*Esc to cancel/u;
const SCROLL_OPTION = /^(\s*(?:([❯↑↓])\s+)?)(\d)\.\s+(\S.*)$/u;

/**
 * Диалог, чей список пунктов Claude Code прокручивает сам (низкое окно, ADR
 * 0003): `{ scrolled: true, question, body, options: [{ n, text }], typing,
 * multi }` или `null`. Без меток `↓`/`↑` — `null`: целый диалог разбирает
 * `dialogOptions`, который на прокрученном отказывает (`↓ 3.` сбивает колонку).
 *
 * Как `dialogOptions`, только номер может стоять за меткой, а номера идут
 * подряд не обязательно с 1. Курсор `❯ N.` обязателен: список держит его на
 * виду; подвал `Enter to select · Esc to cancel` — тоже. Что на экране тот самый вопрос, решает сверка с файлом хука — здесь
 * только разбор.
 */
function scrolledDialog(screen) {
  if (inputBox(screen) !== null) return null;
  const lines = screenLines(screen);
  const parse = (line) => {
    const m = SCROLL_OPTION.exec(line);
    return m ? { column: m[1].length, mark: m[2] ?? '', n: Number(m[3]), text: m[4].trim() } : null;
  };
  let cursor = lines.length - 1;
  while (cursor >= 0 && parse(lines[cursor])?.mark !== '❯') cursor -= 1;
  if (cursor < 0) return null;
  const { column } = parse(lines[cursor]);
  const asOption = (line) => {
    const o = parse(line);
    return o && o.column === column ? o : null;
  };
  const deeper = (line) => line.trim() !== '' && line.length - line.trimStart().length > column;
  let top = cursor - 1;
  while (top >= 0 && (asOption(lines[top]) || deeper(lines[top]))) top -= 1;
  let end = cursor + 1;
  for (; end < lines.length; end++) {
    if (asOption(lines[end]) || deeper(lines[end])) continue;
    if (RULE_ANY.test(lines[end]) && asOption(lines[end + 1] ?? '')) continue;
    break;
  }
  // Узкое окно переносит подвал на две строки: части ищутся в склеенном.
  if (!footerOk(lines.slice(end)) || !SELECT_FOOTER.test(lines.slice(end).join(' '))) return null;
  const entries = [];
  for (let i = top + 1; i < end; i++) {
    const option = asOption(lines[i]);
    if (option) entries.push(option);
  }
  if (entries.length > MAX_OPTIONS || !entries.some((o) => o.mark === '↓' || o.mark === '↑')) return null;
  if (!entries.every((o, i) => i === 0 || o.n === entries[i - 1].n + 1)) return null;
  let question = '';
  let ruleAt = -1;
  for (let i = top; i >= 0; i--) {
    const line = lines[i].trim();
    if (!question && line && !RULE_ANY.test(line)) question = line;
    if (RULE_SOLID.test(lines[i])) { ruleAt = i; break; }
  }
  // Без предела `MAX_BODY`: вопрос сверяется с файлом целиком, а экран сам ограничивает длину.
  const body = lines.slice(ruleAt + 1, top + 1).map((l) => l.trim()).filter(Boolean).join('\n');
  const options = entries.map(({ n, text }) => ({ n, text }));
  const typing = entries.some((o) => o.mark === '❯' && FREE_TEXT.test(o.text));
  const multi = options.filter((o) => CHECKBOX.test(o.text)).length >= 2
    && lines.slice(top + 1, end).some((l) => SUBMIT.test(l));
  return { scrolled: true, question, body, options, typing, multi };
}

export {
  plainScreen, inputBox, inputBoxState, sameInput, normTitle, pickPane, hasMark, dialogOptions, scrolledDialog, ASK_HEADER,
  claudeInputBox, codexInputBox, agyInputBox,
};
