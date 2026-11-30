/**
 * Картинка клавиши ответа для StreamDock. Чистая, без I/O.
 *
 * Шрифт, поля и разметка — те же, что у слотов (`render.js`). Пустую клавишу
 * плагин узнаёт по тому, что в картинке нет `<text`: рисовать на ней текст
 * нельзя, а на остальных он обязан быть.
 */
import { textW, esc, open, FONT, TEXT_W } from './render.js';

// Синий и фиолетовый: у слотов таких нет, и ряд ответов не спутать с рядом
// сессий. Enter отличается от ответа — он отправляет набранное.
const BG = { option: '#1565c0', enter: '#6a1b9a', blank: '#141416' };

const LABEL_MAX = 64;
const LABEL_MIN = 36;

function answerSvg(label, kind) {
  const parts = [open(128), `<rect width="128" height="128" fill="${BG[kind] ?? BG.blank}"/>`];
  if (kind === 'option' || kind === 'enter') {
    let size = LABEL_MAX;
    while (size > LABEL_MIN && textW(label, size) > TEXT_W) size -= 1;
    // Треть кегля — поправка на то, что y у <text> это база буквы.
    const y = Math.round(64 + size * 0.35);
    parts.push(`<text x="64" y="${y}" text-anchor="middle" font-family="${FONT}" font-size="${size}" fill="#ffffff">${esc(label)}</text>`);
  }
  parts.push('</svg>');
  return parts.join('');
}

export { answerSvg };
