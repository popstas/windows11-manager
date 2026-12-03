/**
 * Картинка клавиши ответа для StreamDock. Чистая, без I/O.
 *
 * Шрифт, поля и разметка — те же, что у слотов (`render.js`). Пустую клавишу
 * плагин узнаёт по тому, что в картинке нет `<text`: рисовать на ней текст
 * нельзя, а на остальных он обязан быть.
 */
import { textW, esc, open, FONT, TEXT_W } from './render.js';

// Синий и фиолетовый: у слотов таких нет, и ряд ответов не спутать с рядом
// сессий. Enter отличается от ответа — он отправляет набранное. Малиновый у
// команды (вставляет `/команду` в пустое поле): не ответ, не Enter и не
// бирюза детей у слотов.
const BG = { option: '#1565c0', enter: '#6a1b9a', command: '#ad1457', blank: '#141416' };

const LABEL_MAX = 64;
// Надпись команды задаёт человек в конфиге (`compact`, `worklog`), ей можно мельче.
const LABEL_MIN = { option: 36, enter: 36, command: 20 };

/** Надпись, которая влезает в `TEXT_W` кеглем `min`: лишние буквы — в `…`. */
function fitLabel(label, min) {
  if (textW(label, min) <= TEXT_W) return label;
  const chars = [...label];
  while (chars.length && textW(`${chars.join('')}…`, min) > TEXT_W) chars.pop();
  return `${chars.join('')}…`;
}

function answerSvg(rawLabel, kind) {
  const parts = [open(128), `<rect width="128" height="128" fill="${BG[kind] ?? BG.blank}"/>`];
  if (kind in LABEL_MIN) {
    const label = fitLabel(rawLabel, LABEL_MIN[kind]);
    let size = LABEL_MAX;
    while (size > LABEL_MIN[kind] && textW(label, size) > TEXT_W) size -= 1;
    // Треть кегля — поправка на то, что y у <text> это база буквы.
    const y = Math.round(64 + size * 0.35);
    parts.push(`<text x="64" y="${y}" text-anchor="middle" font-family="${FONT}" font-size="${size}" fill="#ffffff">${esc(label)}</text>`);
  }
  parts.push('</svg>');
  return parts.join('');
}

export { answerSvg };
