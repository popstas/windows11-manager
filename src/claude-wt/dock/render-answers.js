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

function answerSvg(rawLabel, kind) {
  return [
    open(128), `<rect width="128" height="128" fill="${BG[kind] ?? BG.blank}"/>`, ...partsOf(rawLabel, kind), '</svg>',
  ].join('');
}

export { answerSvg };
