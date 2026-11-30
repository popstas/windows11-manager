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

export { plainScreen, inputBox, normTitle, pickPane, hasMark };
