/**
 * Поле ввода агента по значению `vendor`: разборщик берётся из таблицы агентов.
 * Сами разборщики экрана — в `wezterm-screen.js`; отдельный модуль нужен, чтобы
 * не было цикла `wezterm-screen.js` ↔ `vendors.js`. Чистые функции, без I/O.
 */
import { vendorOf } from './vendors.js';
import { plainScreen } from './wezterm-screen.js';

// Состояние поля ввода: `{ text, visibleText } | null`.
// `null` — поля на экране нет (диалог, copy mode, неизвестный вендор).
// `text: null` — поле есть, но полный текст нельзя проверить (прокрученный `agy`
// или свёрнутый `[Pasted Content N chars]` в `codex`); `visibleText` при этом
// хранит видимый хвост (или `''`, если низ прокручен за `↓ N more lines`).
function inputBoxState(screen, vendor = 'claude') {
  const res = vendorOf(vendor).inputBox?.(screen);
  return res ? { text: res.text, visibleText: res.visibleText } : null;
}

function inputBox(screen, vendor = 'claude') {
  return inputBoxState(screen, vendor)?.text ?? null;
}

// У известных агентов (`inputBox !== null`) мягкий перенос, перенос внутри слова
// и таб в get-text неотличимы от пробела — сравниваем без пробелов.
// Для неизвестного агента (`inputBox === null`) остаётся точное сравнение.
const sameInput = (box, text, vendor = 'claude') => typeof box === 'string'
  && (vendorOf(vendor).inputBox
    ? box.replace(/\s/gu, '') === String(text).replace(/\s/gu, '')
    : box === String(text).trim());

/** Совпала ли скрытая (свёрнутая/прокрученная) вставка с отправленным текстом по правилу агента. */
const landedOpaque = (visibleText, text, vendor = 'claude') => Boolean(vendorOf(vendor).landedOpaque?.(visibleText, text));

/**
 * Видна ли на экране хоть одна метка ответа (`choices.marks`).
 *
 * Метка — первые буквы и цифры строки ответа, без пробелов и знаков. С экрана
 * оставляется то же самое, через все строки сразу: так находится и строка,
 * которую терминал перенёс. Бледное не считается — это подсказка, а не ответ.
 * У строгого агента смотрится только вывод над полем ввода (нет поля — меток не
 * видно), у Claude — весь экран, поле там быть не обязано.
 */
function hasMark(rawScreen, marks, vendor = 'claude') {
  const rec = vendorOf(vendor);
  const visible = rec.strict ? rec.inputBox?.(rawScreen)?.output ?? '' : plainScreen(rawScreen);
  const text = visible.replace(/[^\p{L}\p{N}]+/gu, '');
  return (marks ?? []).some((mark) => Boolean(mark) && text.includes(mark));
}

export { inputBox, inputBoxState, sameInput, landedOpaque, hasMark };
