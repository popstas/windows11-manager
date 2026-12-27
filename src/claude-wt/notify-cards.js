/**
 * Карточки-уведомления агентов («нужен nb / проверяю / свободен»): память
 * службы, без I/O и таймеров. Перезапуск службы их теряет — так задумано.
 */
const TYPES = ['alert', 'busy', 'success'];

// Порт открыт в сеть без авторизации: чужие id не должны копить память без конца.
const MAX_CARDS = 50;

const urgent = (card) => card.type !== 'success';

/**
 * Одна карточка на сессию. Просроченные и закрытые выпадают при чтении.
 *
 * `isClosed(id)` — `true`: сессия есть в списке и закрыта; `false`: есть и
 * открыта; `undefined`: не знаем (нет в списке, список не прочитан). Закрытой
 * верим только после того, как при этой карточке сессия хоть раз была открытой:
 * дамп отстаёт, и только что переоткрытая сессия ещё значится в нём мёртвой.
 */
function createNotifyCards({ now = Date.now, isClosed = () => false } = {}) {
  const cards = new Map();
  let seq = 0;

  function closed(card) {
    const state = isClosed(card.id);
    if (state === false) card.seenOpen = true;
    return state === true && card.seenOpen;
  }

  /** Живые карточки, видимая — первой: alert и busy раньше success, внутри новее выше. */
  function live() {
    for (const card of cards.values()) {
      if (now() >= card.expiresAt || closed(card)) cards.delete(card.id);
    }
    return [...cards.values()].sort((a, b) => urgent(b) - urgent(a) || b.seq - a.seq);
  }

  function current() {
    const [card, ...rest] = live();
    return card ? { card, more: rest.filter(urgent).length } : null;
  }

  return {
    /** `false` — места нет (`MAX_CARDS` живых карточек других сессий). */
    put({ id, who, type, text, ttlMs }) {
      if (!cards.has(id) && live().length >= MAX_CARDS) return false;
      const card = { id, who, type, text, expiresAt: now() + ttlMs, seq: ++seq, seenOpen: false };
      closed(card);
      cards.set(id, card);
      return true;
    },
    clear: (id) => { cards.delete(id); },
    current,
    count: () => live().length,
    dismiss() {
      const shown = current();
      if (shown) cards.delete(shown.card.id);
    },
  };
}

export { createNotifyCards, TYPES, MAX_CARDS };
