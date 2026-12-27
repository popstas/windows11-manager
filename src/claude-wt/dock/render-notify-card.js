/**
 * Карточка-уведомление на клавише StreamDock: тот же вид, что у карточки
 * сессии (`slotSvg`), — сверху кто просит, ниже крупный текст. Чистая.
 */
import {
  open, esc, fit, layoutTitle, titleBaselines, textW, FONT, PAD, TEXT_W, BG, BG_CACHE, RING_DISC,
} from './render.js';

const CARD_BG = { alert: BG_CACHE, busy: BG.review, success: BG.active };

const WHO_SIZE = 12;
// Круг `+N` в правом верхнем углу; подпись `who` кончается, не доходя до него.
const MORE_CX = 110;
const MORE_CY = 18;
const MORE_R = 13;
const WHO_W_MORE = MORE_CX - MORE_R - 4 - PAD;

const moreLabel = (more) => (more > 0 ? `+${more}` : '');

/** Что написано на карточке и каким кеглем — общее для клавиши и скина рабочего стола. */
function cardLayout({ card, more }) {
  const who = fit(card.who, more > 0 ? WHO_W_MORE : TEXT_W, WHO_SIZE);
  return { who, ...layoutTitle(card.text), more: moreLabel(more) };
}

const text = (x, y, size, value, extra = '') => (
  `<text x="${x}" y="${y}" font-family="${FONT}" font-size="${size}" fill="#ffffff"${extra}>${esc(value)}</text>`
);

function notifyCardSvg(shown) {
  const { who, size, lines, more } = cardLayout(shown);
  const baselines = titleBaselines(size, lines.length);
  return [
    open(128),
    `<rect width="128" height="128" fill="${CARD_BG[shown.card.type]}"/>`,
    text(PAD, 20, WHO_SIZE, who, ' fill-opacity="0.75"'),
    ...lines.map((line, i) => text(PAD, baselines[i], size, line)),
    more && `<circle cx="${MORE_CX}" cy="${MORE_CY}" r="${MORE_R}" fill="${RING_DISC}"/>`
      // Кегль уменьшается, когда `+10` и шире перестаёт влезать в круг.
      + text(MORE_CX, MORE_CY + 5, Math.min(14, Math.floor((14 * (2 * MORE_R - 4)) / textW(more, 14))), more,
        ' text-anchor="middle" font-weight="bold"'),
    '</svg>',
  ].filter(Boolean).join('');
}

export { notifyCardSvg, cardLayout, CARD_BG };
