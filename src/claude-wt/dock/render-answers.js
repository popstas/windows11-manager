/**
 * Картинка клавиши ответа для StreamDock. Чистая, без I/O.
 *
 * Шрифт, поля и разметка — те же, что у слотов (`render.js`). Пустую клавишу
 * плагин узнаёт по тому, что в картинке нет `<text`: рисовать на ней текст
 * нельзя, а на остальных он обязан быть.
 */
import {
  textW, esc, open, FONT, TEXT_W, wrap, fit, layoutTitle, LINE_RATIO as TITLE_LINE_RATIO, PAD, shortTitle, titleBaselines,
} from './render.js';

// Синий и фиолетовый: у слотов таких нет, и ряд ответов не спутать с рядом
// сессий. Enter отличается от ответа — он отправляет набранное. Малиновый у
// команды (вставляет `/команду` в пустое поле): не ответ, не Enter и не
// бирюза детей у слотов. Ответ с Enter (`да`, `continue`) отправляет —
// оливковый, не зелёный `active` и не бирюза детей; пункт диалога — оранжевый.
const BG = {
  option: '#1565c0', enter: '#6a1b9a', command: '#ad1457', reply: '#558b2f', dialog: '#e65100', menu: '#37474f',
  // «Ждёт меня» — коричневый: переход в другое окно, не ответ и не команда.
  goto: '#5d4037',
  // `копир.` — индиго (буфер, не терминал), `compact →` — бирюзово-синий:
  // отправляет, как ответ с Enter, но два промпта.
  copy: '#283593', compact: '#00838f',
  blank: '#141416',
};

const LABEL_MAX = 64;
// Надпись команды задаёт человек в конфиге (`compact`, `worklog`), ей можно
// мельче. Пункт диалога рисуется отдельно (`dialogParts`).
const LABEL_MIN = { option: 36, enter: 36, reply: 20, menu: 20, copy: 20, compact: 20 };

// Команда (скилл) и имя у «Ждёт меня» переносятся по правилам имени слота
// (`layoutTitle` из render.js): самый крупный кегль, при котором видно целиком,
// перенос по пробелу и после `-`, `_`, `/`. Команда — во всю клавишу и по
// центру, с прежним верхним кеглем; имя — в полосе имени слота, слева, а
// стрелка — строкой над ним, на месте имени проекта у слота.
const GOTO_ARROW_SIZE = 24;
const GOTO_ARROW_Y = 22;

/** Надпись команды: строки по центру клавиши. */
function commandParts(label) {
  const { size, lines } = layoutTitle(label, { height: 128 - PAD * 2, max: LABEL_MAX });
  const lh = Math.round(size * TITLE_LINE_RATIO);
  const y0 = Math.round(64 - (lines.length * lh) / 2 + size * 0.8);
  return lines.map((line, i) => (
    `<text x="64" y="${y0 + i * lh}" text-anchor="middle" font-family="${FONT}" font-size="${size}" fill="#ffffff">${esc(line)}</text>`
  ));
}

/** «Ждёт меня»: стрелка сверху, имя сессии — как на клавише слота. */
function gotoParts(label) {
  const name = shortTitle(String(label ?? '').replace(/^→\s*/, ''));
  const { size, lines } = layoutTitle(name);
  const ys = titleBaselines(size, lines.length);
  return [
    `<text x="${PAD}" y="${GOTO_ARROW_Y}" font-family="${FONT}" font-size="${GOTO_ARROW_SIZE}" font-weight="bold" fill="#ffffff">→</text>`,
    ...lines.map((line, i) => (
      `<text x="${PAD}" y="${ys[i]}" font-family="${FONT}" font-size="${size}" fill="#ffffff">${esc(line)}</text>`
    )),
  ];
}

/** Надпись, которая влезает в `TEXT_W` кеглем `min`: лишние буквы — в `…`. */
function fitLabel(label, min) {
  if (textW(label, min) <= TEXT_W) return label;
  const chars = [...label];
  while (chars.length && textW(`${chars.join('')}…`, min) > TEXT_W) chars.pop();
  return `${chars.join('')}…`;
}

// Пункт диалога: номер крупно сверху, текст пункта — до трёх строк под ним.
const DIALOG_NUMBER_SIZE = 34;
const DIALOG_NUMBER_Y = 40;
const DIALOG_TEXT_TOP = 52;
const DIALOG_TEXT_BOTTOM = 122;
const DIALOG_TEXT_MAX = 24;
const DIALOG_TEXT_MIN = 14;
const DIALOG_LINES = 3;
const LINE_RATIO = 1.2;

/** Кегль и строки текста пункта: самый крупный, при котором влезает целиком, иначе мелкий с `...`. */
function layoutOption(text) {
  const whole = String(text ?? '').trim().replace(/\s+/g, ' ');
  for (let size = DIALOG_TEXT_MAX; size >= DIALOG_TEXT_MIN; size -= 1) {
    const maxLines = Math.min(DIALOG_LINES, Math.floor((DIALOG_TEXT_BOTTOM - DIALOG_TEXT_TOP) / (size * LINE_RATIO)));
    const { lines, rest } = wrap(whole, size, maxLines, false);
    if (!rest && lines.length) return { size, lines };
  }
  const size = DIALOG_TEXT_MIN;
  const { lines, rest } = wrap(whole, size, DIALOG_LINES - 1, true);
  return { size, lines: [...lines, fit(rest, TEXT_W, size)].filter(Boolean) };
}

/** Картинка пункта диалога: `label` — `<номер> <текст пункта>`. */
function dialogParts(label) {
  const [, n = '', text = ''] = /^(\S+)\s*(.*)$/s.exec(String(label)) ?? [];
  const out = [`<text x="64" y="${DIALOG_NUMBER_Y}" text-anchor="middle" font-family="${FONT}" font-size="${DIALOG_NUMBER_SIZE}" font-weight="bold" fill="#ffffff">${esc(n)}</text>`];
  const { size, lines } = layoutOption(text);
  const lh = Math.round(size * LINE_RATIO);
  lines.forEach((line, i) => {
    const y = DIALOG_TEXT_TOP + Math.round(size * 0.85) + i * lh;
    out.push(`<text x="64" y="${y}" text-anchor="middle" font-family="${FONT}" font-size="${size}" fill="#ffffff">${esc(line)}</text>`);
  });
  return out;
}

/** Надпись ответа, Enter, пункта меню: одна строка по центру, кегль от `LABEL_MAX` до своего минимума. */
function labelParts(rawLabel, kind) {
  const label = fitLabel(rawLabel, LABEL_MIN[kind]);
  let size = LABEL_MAX;
  while (size > LABEL_MIN[kind] && textW(label, size) > TEXT_W) size -= 1;
  // Треть кегля — поправка на то, что y у <text> это база буквы.
  const y = Math.round(64 + size * 0.35);
  return [`<text x="64" y="${y}" text-anchor="middle" font-family="${FONT}" font-size="${size}" fill="#ffffff">${esc(label)}</text>`];
}

function partsOf(rawLabel, kind) {
  if (kind === 'dialog') return dialogParts(rawLabel);
  if (kind === 'command') return commandParts(rawLabel);
  if (kind === 'goto') return gotoParts(rawLabel);
  return kind in LABEL_MIN ? labelParts(rawLabel, kind) : [];
}

const svg = (bg, parts) => [open(128), `<rect width="128" height="128" fill="${bg}"/>`, ...parts, '</svg>'].join('');

function answerSvg(rawLabel, kind) {
  return svg(BG[kind] ?? BG.blank, partsOf(rawLabel, kind));
}

// Значки клавиш Answer — контуры в поле 24×24 (макет mock2.mjs).
const ICONS = {
  list: '<path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01"/>',
  msg: '<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>',
  eye: '<path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/>',
  x: '<path d="M18 6 6 18M6 6l12 12"/>',
  next: '<path d="M5 12h14M12 5l7 7-7 7"/>',
  prev: '<path d="M19 12H5M12 19l-7-7 7-7"/>',
  term: '<path d="m7 11 2-2-2-2M11 13h4"/><rect x="3" y="3" width="18" height="18" rx="2"/>',
  clock: '<circle cx="12" cy="13" r="8"/><path d="M12 9v4l2 2M5 3 2 6M22 6l-3-3"/>',
  flag: '<path d="M4 15s1-1 4-1 5 2 8 2 4-1 4-1V3s-1 1-4 1-5-2-8-2-4 1-4 1zM4 22v-7"/>',
};
const ICON_BG = '#000000';
const BADGE = '#ef6c00';
// Цвета надписей действий Answer — те же, что у ряда ответов терминала.
const TONES = { option: BG.option, enter: BG.enter, dialog: BG.dialog, esc: BG.menu };
// Плагин считает клавишу пустой, когда в картинке нет `<text`.
const NOT_BLANK = '<text fill="none">.</text>';

const icon = (name, x, y, scale, color, width = 1.6) => `<g transform="translate(${x} ${y}) scale(${scale})" fill="none" stroke="${color}" stroke-width="${width}" stroke-linecap="round" stroke-linejoin="round">${ICONS[name]}</g>`;

/** Число непрочитанных кругом поверх угла; ноль — круга нет. */
function badgeParts(count) {
  if (!count) return [];
  const n = Math.min(count, 99);
  const size = Math.round(n > 9 ? 22 * 1.05 : 22 * 1.25);
  return [
    `<circle cx="102" cy="28" r="27" fill="${ICON_BG}"/><circle cx="102" cy="28" r="22" fill="${BADGE}"/>`,
    `<text x="102" y="37" text-anchor="middle" font-family="${FONT}" font-size="${size}" font-weight="bold" fill="#ffffff">${n}</text>`,
  ];
}

/**
 * Клавиша Answer: значок с удержанием в углу, значок с подписью, значок с числом
 * или одна надпись. `noHold` — та же клавиша с удержанием, у которой его сейчас
 * нет: значок на месте и так же яркий, угол пуст.
 */
function deckSvg({ label, tone, icon: name, holdIcon, noHold, badge }) {
  if (!name) return svg(TONES[tone], labelParts(label, 'option'));
  if (holdIcon || noHold) {
    const corner = holdIcon ? [icon(holdIcon, 86, 86, 1.45, '#8a8a8a', 2)] : [];
    return svg(ICON_BG, [icon(name, 8, 8, 3.6, '#d0d0d0'), ...corner, NOT_BLANK]);
  }
  if (label) {
    return svg(ICON_BG, [
      icon(name, 31, 12, 2.75, '#d0d0d0'),
      `<text x="64" y="112" text-anchor="middle" font-family="${FONT}" font-size="22" fill="#ffffff">${esc(label)}</text>`,
    ]);
  }
  return svg(ICON_BG, [icon(name, 16, 16, 4, '#9a9a9a'), ...badgeParts(badge), NOT_BLANK]);
}

/** Картинка действия клавиши; нет действия — пустая. */
function keySvg(action) {
  if (!action) return answerSvg('', 'blank');
  if (action.kind === 'deck') return deckSvg(action);
  const picture = answerSvg(action.label, action.kind);
  // Пункт меню с удержанием (`show`): мелкий значок того, что оно откроет.
  if (!action.holdIcon) return picture;
  return picture.replace('</svg>', `${icon(action.holdIcon, 92, 92, 1.3, '#b8c4ca', 2)}</svg>`);
}

export { answerSvg, keySvg };
