/**
 * Карточки-уведомления (docs/rules/notify-card.md): приём `claude-notify-card`
 * (http `/claude-wt/notify-card`) и то, что отдаётся клавише доски и скину
 * Rainmeter.
 */
import { TYPES } from '../claude-wt/notify-cards.js';
import { notifyCardSvg, cardLayout, CARD_BG } from '../claude-wt/dock/render-notify-card.js';

const DEFAULT_TTL_MS = 30 * 60_000;
const MIN_TTL_MS = 1000;
const MAX_TTL_MS = 24 * 3600_000;
// Столько обычной русской фразы влезает в три строки клавиши без многоточия.
const TEXT_MAX = 40;
const WHO_MAX = 200;
const ID = /^[^\s\p{Cc}]{1,128}$/u;

const IDLE_EVERY_MS = 60_000;
const IDLE_TIMEOUT_MS = 3000;
const BLANK = {
  type: 'image/svg+xml; charset=utf-8',
  body: '<svg xmlns="http://www.w3.org/2000/svg" width="128" height="128" viewBox="0 0 128 128"><rect width="128" height="128" fill="#141416"/></svg>',
};
// Дребезг платы доски: второе нажатие сняло бы следующую карточку.
const PRESS_HOLD_MS = 1000;

// Переводы строк сломали бы восемь строк скина, а управляющие знаки и
// одиночные суррогаты — SVG.
const oneLine = (value) => value.replace(/[\s\p{Cc}\p{Cs}\uFFFE\uFFFF]+/gu, ' ').trim();

/** `{id, who, type, text, ttlMs}` или `{id, clear: true}`; отказ — `{error}`. */
function parseNotifyCard(body) {
  const { id, who = '', type, text, ttlMs = DEFAULT_TTL_MS, clear } = body ?? {};
  if (typeof id !== 'string' || !ID.test(id)) return { error: 'bad id' };
  if (clear === true) return { id, clear };
  if (!TYPES.includes(type)) return { error: `type must be ${TYPES.join('|')}` };
  if (typeof who !== 'string' || who.length > WHO_MAX) return { error: 'bad who' };
  const line = typeof text === 'string' ? oneLine(text) : '';
  if (!line || [...line].length > TEXT_MAX) return { error: `text must be 1-${TEXT_MAX} characters` };
  if (!Number.isInteger(ttlMs) || ttlMs < MIN_TTL_MS || ttlMs > MAX_TTL_MS) return { error: 'ttlMs must be 1s-24h' };
  return { id, card: { id, who: oneLine(who), type, text: line, ttlMs } };
}

function notifyCardCommands({ cards, log }) {
  const refuse = (error) => {
    log(`notify-card: отказ — ${error}`, 'warn');
    return { httpStatus: 400, error };
  };
  return {
    async 'claude-notify-card'(payload) {
      const { error, id, clear, card } = parseNotifyCard(payload);
      if (error) return refuse(error);
      if (clear) cards.clear(id);
      else if (!cards.put(card)) return refuse('too many cards');
      return { shown: cards.current()?.card.id === id, count: cards.count() };
    },
  };
}

/** `isClosed` для `createNotifyCards`: жив ли процесс сессии по дампу ccfzf. */
function sessionClosed(winMan) {
  return (id) => {
    try {
      const live = winMan.claudeWtDumpSession?.(id)?.live;
      return typeof live === 'boolean' ? !live : undefined;
    } catch {
      return undefined;
    }
  };
}

const rgb = (hex) => [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16)).join(',');

/** Клавиша доски, нажатие на неё и строки для скина рабочего стола. */
function createNotifyCardView({ cards, getCfg, log, fetchImpl = fetch, now = Date.now }) {
  let idleUrl = '';
  let image = null;
  let triedAt = -Infinity;
  let pending = null;
  let failed = false;
  let pressedAt = -Infinity;

  async function download(url) {
    try {
      const res = await fetchImpl(url, { signal: AbortSignal.timeout(IDLE_TIMEOUT_MS) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const type = res.headers.get('content-type') ?? '';
      if (!type.startsWith('image/')) throw new Error(`не картинка (${type || 'без типа'})`);
      const body = Buffer.from(await res.arrayBuffer());
      if (url !== idleUrl) return;
      image = { type, body };
      failed = false;
    } catch (e) {
      if (url !== idleUrl) return;
      // Одна строка на серию отказов, а не раз в минуту.
      if (!failed) log(`notify-card: idleImage не скачана — ${e.message}`, 'warn');
      failed = true;
    }
  }

  /** Картинка клавиши без карточек: не чаще раза в минуту, при отказе — прошлая. */
  async function idle() {
    const url = getCfg()?.notifyCard?.idleImage;
    if (typeof url !== 'string' || !url) return BLANK;
    if (url !== idleUrl) {
      idleUrl = url;
      image = null;
      triedAt = -Infinity;
      pending = null;
      failed = false;
    }
    if (!pending && now() - triedAt >= IDLE_EVERY_MS) {
      triedAt = now();
      const job = download(url).finally(() => { if (pending === job) pending = null; });
      pending = job;
    }
    await pending;
    return image ?? BLANK;
  }

  const cardImage = () => {
    const shown = cards.current();
    return shown && { type: BLANK.type, body: notifyCardSvg(shown) };
  };

  return {
    async key() {
      const card = cardImage();
      if (card) return card;
      const picture = await idle();
      // Карточка могла прийти, пока картинка качалась.
      return cardImage() ?? picture;
    },
    /** Восемь строк: тип, цвет, кто, кегль, три строки текста, `+N`. */
    desktop() {
      const shown = cards.current();
      if (!shown) return ['none', '20,20,22', '', '13', '', '', '', ''].join('\n');
      const { who, size, lines, more } = cardLayout(shown);
      const { type } = shown.card;
      return [type, rgb(CARD_BG[type]), who, size, lines[0] ?? '', lines[1] ?? '', lines[2] ?? '', more].join('\n');
    },
    press() {
      if (now() - pressedAt < PRESS_HOLD_MS) return;
      pressedAt = now();
      cards.dismiss();
    },
  };
}

export { parseNotifyCard, notifyCardCommands, createNotifyCardView, sessionClosed };
