// src/claude-wt/dock/slots.js
/**
 * Снимок слотов физической доски StreamDock.
 *
 * Снимок свой, но строитель — тот же, что у экспорта в Home Assistant
 * (`buildSlots`), и умолчания те же: общие сессии на доске и на панели обязаны
 * стоять в одном порядке, а разойтись ему негде — функция одна. Различия три:
 * дочерних сессий head на доске нет (решение Стаса 30.11), пока включён
 * `hideChildren`, погашенных сессий — пока включён `hideDimmed`, а тихий ход
 * сессию непрочитанной не делает, как и на панели задач (`quietHidesButton`).
 * На панели openHASP всё это как раньше: речь была только о доске.
 *
 * Почему не `haExport.slots()` напрямую: тот наполняется тиком экспорта, а тик
 * заводится только по подключению к брокеру. Доска от брокера не зависит вовсе
 * — слушатель поднимается без mqtt, `focus` локальный, — и, взяв чужой снимок,
 * мы гасили бы кнопки ровно тогда, когда всё нужное для их работы живо.
 */
import { createHash } from 'node:crypto';
import { buildSlots, sessionIdForSlot } from '../ha/session-slots.js';
import { labelSessions, normalizeSort } from '../ha/session-groups.js';
import { quietHidesButton } from '../taskbar-helpers.js';
import { quietChildSession } from '../bell-children-helpers.js';
import { boundedNumber, cacheRed } from '../cache-red-helpers.js';
import { childrenMutedNow } from '../child-ids.js';
import { slotSvg, CONTEXT_LEVELS, CONTEXT_TOKEN_LEVELS, modelLetter } from './render.js';
import { expandSnoozed, waitingSessions } from './waiting.js';
import { navRow } from './nav-row.js';

const DEFAULT_SLOTS = 5;
const DEFAULT_INTERVAL_SEC = 3;

// Сколько отданных снимков помнить для нажатий по версии. Плагин рисует
// последний полученный, запас — на нажатие, разминувшееся с опросом.
const KEEP_FRAMES = 3;

// Обычная сборка на nb — 132–240 мс (замер 2026-11-30), порог стоит выше неё:
// иначе лог забивала бы норма, а не повтор бага «GET слота 21 с».
const SLOW_BUILD_MS = 500;

// Долгий опрос `GET /claude-wt/slots?wait=`: признак поддержки на каждом ответе
// и частота сборки кадра, пока кто-то ждёт. Сборка читает сеть и зовёт
// `getWindows()` (`claudeWtSessions`), поэтому она не чаще прежнего опроса
// плагина, 2 с; `interval` из конфига не годится — `0` там допустим.
const SLOTS_WAIT_HEADER = 'X-Slots-Wait';
const SLOTS_REBUILD_MS = 2000;

/**
 * Число из конфига, где ноль — осмысленное значение, а не «не задано».
 *
 * `||` тут ловушка: явный `slots: 0` (доска фактически выключена) или
 * `interval: 0` (снимок каждый раз заново) молча превратились бы в
 * умолчание. `??` берёт значение только когда оно вправду не задано; мусор
 * (`NaN`, отрицательное) откатывается к умолчанию отдельной проверкой, а
 * дробное усекается — наружу не должен уехать бессмысленный `count`.
 */
function nonNegativeInt(value, fallback) {
  const n = Number(value ?? fallback);
  return Number.isFinite(n) && n >= 0 ? Math.trunc(n) : fallback;
}

/**
 * Пороги цвета кольца. Разбор тот же, что у `contextLevels` в ccfzf-picker
 * (`normalizeContextLevels` в config-shape.js), чтобы строку можно было
 * скопировать оттуда: мусор сбрасывает только свой порог, 0 выключает ступень.
 */
function normalizeContextLevels(raw, defaults = CONTEXT_LEVELS, max = 100) {
  return Object.fromEntries(Object.entries(defaults)
    .map(([name, fallback]) => [name, boundedNumber(raw?.[name], max, fallback)]));
}

/**
 * Пороги цвета кольца из блока `streamdock`: проценты окна (запасные, без
 * токенов) и токены в тысячах. Блок не обязан быть включён: дашборд читает
 * пороги и когда доски нет, а секции нет вовсе — умолчания.
 */
function contextThresholds(config) {
  const raw = config?.streamdock;
  return {
    contextLevels: normalizeContextLevels(raw?.contextLevels),
    // Потолок 10 млн токенов: выше — опечатка, а не порог.
    contextTokenLevels: normalizeContextLevels(raw?.contextTokenLevels, CONTEXT_TOKEN_LEVELS, 10_000),
  };
}

/**
 * Настройки доски. `null` — доски нет: у сервера тогда нет и роутов.
 *
 * `sort` читается и под именем `sessionsSort`: так этот же ключ называется в
 * блоке `homeassistant`, и человек, скопировавший строку оттуда, получил бы
 * молчаливое умолчание вместо своего порядка.
 */
function dockConfig(config) {
  const raw = config?.streamdock;
  if (!raw || raw.enabled === false) return null;
  return {
    slots: nonNegativeInt(raw.slots, DEFAULT_SLOTS),
    intervalMs: nonNegativeInt(raw.interval, DEFAULT_INTERVAL_SEC) * 1000,
    sort: normalizeSort(raw.sort ?? raw.sessionsSort),
    openOnly: raw.openOnly !== false,
    hideChildren: raw.hideChildren !== false,
    hideDimmed: raw.hideDimmed !== false,
    ...contextThresholds(config),
  };
}

/**
 * Снимок вместе с картинками и отпечатком.
 *
 * Отпечаток считается по id сессий и SVG. Id наружу не уходят (ответ идёт без
 * авторизации), но в хэш входят: две разные сессии могут нарисоваться
 * одинаково, и без id нажатие после подмены ушло бы не в ту.
 *
 * `mode` — чей это ряд: `''` — обычный, `nav:<S>:<nonce>` — ряд группы при
 * меню сессии S (`navRow`). Он тоже в хэше: ряд группы и обычный ряд не
 * совпадут по версии даже при одинаковых картинках, а повторно открытое меню
 * той же сессии получит новую версию.
 */
function makeFrame(snapshot, { contextLevels, contextTokenLevels }, mode = '') {
  const slots = snapshot.map((s) => ({ slot: s.slot, svg: slotSvg(s, { contextLevels, contextTokenLevels }) }));
  const version = createHash('sha256')
    .update(JSON.stringify([mode, slots.map(({ svg }, i) => [snapshot[i].id, svg])]))
    .digest('hex')
    .slice(0, 16);
  return { version, slots, snapshot, mode };
}

/**
 * Красить ли сессию цветом работающих потомков (`BG_CHILDREN`). Одно правило
 * на доску и HTTP-дашборд (dashboard/render.js).
 *
 * О потомках карточка говорит, только когда о самой сессии сказать нечего.
 * Статус `idle` бывает и у просмотренного вопроса, и у сессии с меткой `?`, и
 * у открытого вопроса при состоянии `active`: через 30 минут `settleStale`
 * делает из него `idle`, а вопрос остаётся. Все они ждут человека и остаются
 * серыми.
 */
function childrenActiveFor(session, status) {
  return status === 'idle' && session?.agentState !== 'question'
    && session?.agentQuestionOpen !== true && session?.agentAsks !== true
    && session?.agentChildrenActive === true;
}

/**
 * Слоты с признаками меток и работы потомков. Они добавляются здесь, а не в
 * `buildSlots`: тот общий с панелью openHASP и Home Assistant, а метки, цвет
 * потомков и остывающего кеша есть только на доске. `cache` — `{nowSec,
 * redMin, autoExtendIds}` этой сборки.
 */
function withMarks(slots, sessions, cache) {
  const byId = new Map(sessions.map((s) => [s.id, s]));
  return slots.map((slot) => {
    const s = byId.get(slot.id);
    return {
      ...slot,
      asks: s?.agentAsks === true,
      deploy: Array.isArray(s?.agentDeploy) && s.agentDeploy.length > 0,
      shell: s?.agentShell === true,
      childrenActive: childrenActiveFor(s, slot.status),
      cacheRed: cacheRed(s, slot.status, cache.nowSec, cache.redMin, cache.autoExtendIds),
      // Буква модели у ребёнка без детей, '' — нет (`modelLetter`).
      model: modelLetter(s),
    };
  });
}

function markedSlots(sessions, cfg, cache) {
  return withMarks(buildSlots(sessions, cfg.slots, cfg.sort), sessions, cache);
}

/**
 * Слоты ряда группы в порядке `navRow`. `buildSlots` упорядочил бы список
 * заново (`orderSessions`) и снёс бы «head и coord первыми», а менять его
 * нельзя — он общий с панелью openHASP. Поэтому он строит каждый слот
 * поодиночке, а номер ставится здесь.
 */
function orderedSlots(ordered, cfg, cache) {
  const slots = buildSlots([], cfg.slots, cfg.sort).map((empty, i) => (ordered[i]
    ? { ...buildSlots([ordered[i]], 1, cfg.sort)[0], slot: i + 1 }
    : empty));
  return withMarks(slots, ordered, cache);
}

/**
 * Карта родства: id → id родителя. Полное дерево `heads` из прочитанного
 * дампа, а поверх — `headId` самих сессий (у фейков и старых вызовов `heads`
 * может не быть).
 */
function parentsOf(res, sessions) {
  const out = {};
  for (const s of sessions) if (typeof s.headId === 'string' && s.headId && s.headId !== s.id) out[s.id] = s.headId;
  return { ...out, ...(res.heads ?? {}) };
}

/**
 * `clock` — часы для замера сборки, отдельно от `now`, по которому снимок
 * стареет. `childIds` и `dimmedIds` — id дочерних и погашенных сессий,
 * которых на доске быть не должно. `childrenMuted` — тихий ли режим звонка
 * для детей: тогда ребёнок, если он на доске (ряд группы, `hideChildren:
 * false`), концом хода непросмотренным не красится (`quietChildSession`).
 * `onChange` — смена меню сменила ряд: служба будит долгий опрос слотов.
 * Зовётся синхронно из перехода меню, сборку кадра зовущий откладывает сам.
 */
const autoExtendKey = (set) => [...(set ?? [])].sort().join('\0');

function createDock({
  winMan, config, log, now = Date.now, clock = () => performance.now(),
  childIds = () => new Set(), dimmedIds = () => new Set(), childrenMuted = childrenMutedNow,
  snoozedIds = () => new Set(), autoExtendIds = () => new Set(), wokenUnreadAt = () => 0,
  answerId = () => null, onChange = () => {},
}) {
  const cfg = dockConfig(config);
  if (!cfg) return null;

  let current = makeFrame(buildSlots([], cfg.slots, cfg.sort), cfg);
  // Отданные через `frame()` снимки: версия → снимок, последний отданный — в
  // конце. Именно отданные, а не построенные: сборки ради старых `slot/N.svg`
  // вытеснили бы версию, которая сейчас нарисована у плагина.
  const served = new Map();
  let takenAt = -Infinity;
  // Был ли снимок построен хоть раз. Отдельно от `takenAt`, потому что вопросы
  // разные: `takenAt` — «не пора ли перечитать», `taken` — «есть ли вообще что
  // показывать». Нажатию нужен второй (см. `resolve`).
  let taken = false;
  // Ждущие человека открытые сессии того же снимка (`waitingSessions`), самая
  // давняя первая: клавиша «Ждёт меня» ряда ответов. Считаются по всем
  // сессиям, до отбора слотов: сессия вне пяти слотов тоже ждёт.
  let waiting = [];
  // Последнее удачное чтение: `{ sessions, kids, dim, parents }`. Ряд строится
  // из него, поэтому смена меню пересобирает ряд сразу, без чтения сети.
  let read = null;
  // Меню «ещё» открыто на сессии: `{ id, nonce }` (`setMenuSession`), иначе null.
  let menuFor = null;
  // Сессия, обведённая в `current` как открытая в Answer (`answerId`).
  let lit = null;
  // Отпечаток `autoExtendIds`, с которым построен `current`.
  let lastAutoExtend = '';

  const quietOne = (s) => (quietHidesButton(s) ? { ...s, agentSeen: true } : s);

  /**
   * `claudeWt.cacheRedMin` на эту сборку. Конфиг не прочитался — `undefined`,
   * то есть умолчание (`cacheRed`): кнопки из-за него пропадать не должны.
   */
  function cacheRedMin() {
    try {
      return winMan.getClaudeWtConfig?.().cacheRedMin;
    } catch (e) {
      log(`streamdock: конфиг claudeWt не прочитан — ${e.message}`, 'error');
      return undefined;
    }
  }

  /**
   * Кадр из последнего чтения. Меню открыто и у его сессии есть группа —
   * ряд группы (`navRow`); иначе обычный ряд. `hideChildren` и `hideDimmed` к
   * ряду группы не относятся: в нём только дети и head.
   */
  function build() {
    if (!read) return current;
    const { sessions, kids, dim, parents, muted } = read;
    const quiet = (s) => quietOne(quietChildSession(s, kids, muted));
    // Берётся на каждой сборке, а не вместе с чтением: карточка краснеет и
    // гаснет от хода времени, а порог меняют без перезапуска службы.
    const autoExtend = autoExtendIds();
    lastAutoExtend = autoExtendKey(autoExtend);
    const cache = { nowSec: now() / 1000, redMin: cacheRedMin(), autoExtendIds: autoExtend };
    lit = answerId();
    const light = (list) => list.map((slot) => (lit && slot.id === lit ? { ...slot, answerOpen: true } : slot));
    if (menuFor) {
      const row = navRow({ sessions, focusId: menuFor.id, parents, limit: cfg.slots, sort: cfg.sort });
      if (row.length) return makeFrame(light(orderedSlots(row.map(quiet), cfg, cache)), cfg, `nav:${menuFor.id}:${menuFor.nonce}`);
    }
    const children = cfg.hideChildren ? kids : new Set();
    const dimmed = cfg.hideDimmed ? dim : new Set();
    // Подписи считаются до отбора, по всем сессиям, — как на панели.
    const forSlots = sessions.filter((s) => (s.open || !cfg.openOnly)
      && !children.has(s.id) && !dimmed.has(s.id))
      .map(quiet);
    return makeFrame(light(markedSlots(forSlots, cfg, cache)), cfg);
  }

  function refresh() {
    const at = now();
    if (at - takenAt < cfg.intervalMs) {
      // Окно Answer открыли, закрыли или переключили, либо изменился autoExtend: чтение не нужно, только пересборка кадра.
      if (answerId() !== lit || autoExtendKey(autoExtendIds()) !== lastAutoExtend) current = build();
      return current;
    }
    // Отметка ставится и за неудачу: чтение синхронное, и долгий отказ на
    // каждый опрос держал бы службу так же, как долгая сборка.
    takenAt = at;
    const startedAt = clock();
    try {
      const res = winMan.claudeWtSessions({ openOnly: cfg.openOnly });
      if (!res.ok) throw new Error(res.reason);
      const sessions = labelSessions(res.sessions);
      // Кто ребёнок, нужно и «Ждёт меня» (готовые дети не зовут), поэтому
      // список берётся всегда; он в памяти (`createChildIds`).
      // Погашенные — так же: готовые погашенные «Ждёт меня» не зовут.
      const kids = childIds();
      const dim = dimmedIds();
      const muted = childrenMuted() === true;
      const parents = parentsOf(res, sessions);
      read = { sessions, kids, dim, muted, parents, closed: res.closed };
      current = build();
      waiting = waitingSessions(sessions, kids, dim, {
        snoozed: expandSnoozed(snoozedIds(), parents, res.closed),
        wokenUnreadAt,
      });
      taken = true;
    } catch (e) {
      // Прежний снимок лучше пустых кнопок: дамп на сетевом диске не читается
      // разово чаще, чем ломается насовсем.
      log(`streamdock: сессии не прочитаны — ${e.message}`, 'error');
    } finally {
      const tookMs = Math.round(clock() - startedAt);
      if (tookMs > SLOW_BUILD_MS) log(`streamdock: снимок слотов строился ${tookMs} мс`, 'warn');
    }
    return current;
  }

  /** Кадр отдан при текущем режиме ряда: ряд группы и обычный — разные кнопки. */
  const sameMode = (frame) => frame.mode === current.mode;
  const hitOf = (snapshot, n, mode) => {
    const id = sessionIdForSlot(snapshot, n);
    if (!id) return { empty: true };
    return mode ? { id, nav: true } : { id };
  };

  const slots = () => refresh().snapshot;

  const inRange = (n) => Number.isInteger(n) && n >= 1 && n <= cfg.slots;

  return {
    count: cfg.slots,
    slots,
    svg(n) {
      if (!inRange(n)) return null;
      return refresh().slots.find((s) => s.slot === n).svg;
    },
    /** Картинки всех слотов разом и их версия; версия запоминается для нажатий. */
    frame() {
      const frame = refresh();
      // Удалить и вставить — чтобы повторно отданная версия стала самой свежей.
      served.delete(frame.version);
      served.set(frame.version, frame);
      if (served.size > KEEP_FRAMES) served.delete(served.keys().next().value);
      return { version: frame.version, slots: frame.slots };
    },
    /**
     * Сессия под кнопкой в снимке названной версии. Снимок не перестраивается
     * никогда; версии нет среди отданных — `stale`: пропущенное нажатие лучше
     * поднятого чужого окна.
     */
    resolveAt(n, version) {
      if (!inRange(n)) return null;
      const frame = served.get(version);
      // Кадр другого режима — тоже `stale`: после открытия меню нажатие по
      // обычному ряду подняло бы верхнеуровневую сессию с той же позиции, а
      // после закрытия нажатие по ряду группы — ребёнка.
      if (!frame || !sameMode(frame)) return { stale: true };
      return hitOf(frame.snapshot, n, frame.mode);
    },
    /**
     * Сессия под кнопкой. Снимок по сроку годности **не** перечитывается —
     * берётся тот, что есть, и строится новый, только если снимка не было ни
     * разу.
     *
     * Кнопку жмут не в момент отрисовки. Картинка на доске нарисована прошлым
     * снимком, а срок годности к моменту нажатия обычно уже истёк, и `slots()`
     * построил бы **новый**: при `sort: recent` (умолчание) порядок слотов
     * пересобирает любая активность — `lastActivity` двигает каждый вызов
     * инструмента. Окно расхождения шириной до ~20 секунд было бы открыто
     * постоянно, а промах выглядел бы как «иногда поднимается соседнее окно»,
     * молча.
     *
     * Свежесть при этом не теряется: доска тянет картинки всех кнопок каждые
     * свои `updateInterval`, то есть снимок обновляет тот, кто рисует. Нажатие
     * резолвится по снимку последней отданной картинки — по тому, что человек
     * видит. Картинок никто не тянет (доска выключена) — снимок стареет, но
     * ровно настолько же стара и картинка на кнопке; согласованность тут и есть
     * цель, а не свежесть. Ограничивать возраст снимка сверху нельзя — это
     * вернуло бы ту же дыру.
     */
    resolve(n) {
      if (!inRange(n)) return null;
      const snapshot = taken ? current.snapshot : slots();
      return hitOf(snapshot, n, current.mode);
    },
    /**
     * Меню «ещё» открыто на сессии `id` (`nonce` — номер открытия) или закрыто
     * (`null`). Зовётся синхронно из каждого перехода меню (answers.js), до
     * ответа на `answers/more` и до кадра ответов с новым `mode`: первый же
     * `GET /claude-wt/slots` после перехода отдаёт новый ряд. Ряд строится из
     * последнего чтения, сеть не читается. У сессии без группы ряд и версия
     * не меняются.
     */
    setMenuSession(id, nonce = 0) {
      const next = id ? { id, nonce } : null;
      if (next?.id === menuFor?.id && next?.nonce === menuFor?.nonce) return;
      menuFor = next;
      // Зовётся и из таймера закрытия меню: исключение там уронило бы службу.
      try {
        const before = current.version;
        current = build();
        if (current.version !== before) onChange();
      } catch (e) {
        log(`streamdock: ряд при смене меню не собран — ${e.message}`, 'error');
      }
    },
    /**
     * Ждущие сессии последнего построенного снимка: `[{id, label, at}]`, самая
     * давняя первая. Снимок **не** строится и не перечитывается: кадр ответов
     * зовёт это на каждый опрос, а новых чтений сети на кадр быть не должно.
     * Снимок обновляет опрос слотов; его не было — пусто.
     */
    waiting() {
      return taken ? waiting : [];
    },
    /** Пересчитать `waiting` по последнему чтению (без сети) при смене `wakes`. */
    refreshWaiting() {
      if (!read) return;
      waiting = waitingSessions(read.sessions, read.kids, read.dim, {
        snoozed: expandSnoozed(snoozedIds(), read.parents, read.closed),
        wokenUnreadAt,
      });
    },
  };
}

// Наружу — только `createDock`. `DEFAULT_SLOTS` не экспортируется нарочно: имя
// занято и в `ha/session-slots.js`, где оно значит другое число (9 против 5), и
// два одноимённых экспорта рано или поздно импортируют не тот.
export { createDock, contextThresholds, childrenActiveFor, parentsOf, SLOTS_WAIT_HEADER, SLOTS_REBUILD_MS };
