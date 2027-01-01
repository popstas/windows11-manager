/**
 * Карта команд целиком — общая для обоих транспортов.
 *
 * Живёт в commands/, а не в mqtt/: её импортирует и http-сервер, и через
 * mqtt/ он тянул бы за собой клиент брокера, который ему не нужен.
 */
import { openNewVendors, newCommandName } from '../claude-wt/vendors.js';
import { windowCommands } from './window-commands.js';
import { claudeCommands, parseIdPayload, slotFromPayload } from './claude-commands.js';
import { throttlePress } from './press-throttle.js';
import { createDelayedSlotOff } from './delayed-slot-off.js';
import { sessionIconCommands } from './session-icon-commands.js';
import { taskbarHideCommands, backgroundMarks } from './taskbar-hide-commands.js';
import { inboxCommands } from './inbox-commands.js';
import { sayCommands } from './say-commands.js';
import { bellMailCommands } from './bell-mail-commands.js';
import { notifyCardCommands } from './notify-card-commands.js';

const SLOT_COUNT_DEFAULT = 10;

/**
 * Карта команд целиком.
 *
 * Ограничитель стоит на том, что приходит с физической кнопки платы:
 * `claude-focus-slot` и `claude-snapshot-restore`. Палец, снятый неровно, даёт
 * две-три посылки подряд, а каждая — переход фокуса в Windows, то есть
 * настоящая работа. `claude-focus` без ограничителя: там источник — Enter в
 * списке пикера, дребезжать нечему.
 */
function buildCommandMap({
  winMan, config, log, notify, haExport, publishDone = () => {}, dock = null, taskbar = null, sessionIcons = null, taskbarHide = null, inboxes = null, opening = undefined,
  answers = null, say = null, bellMail = null, closedAnswers = null, answerWindow = null, picker = null, notifyCards = null,
}) {
  const windows = windowCommands({ winMan, config, log, notify });
  const claude = claudeCommands({
    winMan, log, notify, slots: () => haExport.slots(), marks: backgroundMarks(taskbarHide), opening,
  });

  // Панель с toggle:true рисует локальное включение раньше, чем доедет MQTT.
  // Полсекунды — после локального toggle, до ощущения «залипло».
  const schedulePanelSlotOff = createDelayedSlotOff({
    delayMs: 500,
    publish: (slot) => haExport.slotOff(slot),
  });

  /** После собственного перевода фокуса панель обновляем внеочередно. */
  const withRefresh = (fn) => async (payload) => {
    const result = await fn(payload);
    haExport.refresh();
    return result;
  };

  const map = {
    ...windows,
    // Ответ на просьбу сохранить раскладку. Его ждёт модуль power в
    // windows-mqtt перед перезагрузкой: подтверждение брокера говорит лишь о
    // доставке до него, а не о том, что раскладка записана на диск.
    async store(payload) {
      const result = await windows.store(payload);
      publishDone('store');
      return result;
    },
    'claude-focus': withRefresh(claude['claude-focus']),
    // Ограничитель по той же причине, что у claude-focus-slot: источник —
    // палец на панели openHASP, а каждая раскладка — десяток setBounds()
    // подряд, то есть настоящая работа.
    'claude-place': throttlePress(claude['claude-place'], {
      onDrop: (payload) => log(`claude-place ${payload} — отброшено, не чаще раза в секунду`, 'warn'),
    }),
    'claude-focus-slot': throttlePress(
      withRefresh(async (payload) => {
        await claude['claude-focus-slot'](payload);
        // Тело разбираем тем же разбором, что и сам обработчик: сырое
        // `{"slot":3}` давало Number(...) === NaN, слот не находился, и
        // плитка на панели оставалась гореть.
        schedulePanelSlotOff(slotFromPayload(payload));
      }),
      { onDrop: (payload) => log(`claude-focus-slot ${payload} — отброшено, не чаще раза в секунду`, 'warn') },
    ),
    // Нажатие на кнопку доски StreamDock. Ограничитель — по той же причине,
    // что у claude-focus-slot: источник тот же, живой палец на физической
    // кнопке. Слот резолвится по снимку доски, а не по снимку панели: у них
    // разные сроки годности, и кнопка обязана значить то, что на ней
    // нарисовано.
    'claude-dock-press': throttlePress(
      withRefresh(async (payload) => {
        const raw = slotFromPayload(payload);
        const slot = Number(raw);
        // Версию шлёт только плагин claude-wt (`?v=`): слот резолвится по
        // снимку, который у него нарисован. Старый профиль и MQTT версии не
        // знают и ходят по последнему снимку.
        const version = payload?.v;
        const found = (version === undefined ? dock?.resolve(slot) : dock?.resolveAt(slot, version)) ?? null;
        // Два разных события, оба отвечают наружу одним и тем же
        // `{ empty: true }` (форма ответа — интерфейс задачи 4, менять её в
        // обход плана нельзя), но в логе им расходиться нужно: `null` — номер
        // вне диапазона доски, то есть опечатка в настройке кнопки, а не
        // нажатие на пустую. По http такое отсекается 404-м раньше роутера, а
        // по MQTT — нет, и молчать об этом нельзя. `raw`, а не `slot`, — чтобы
        // при пустом или нечисловом теле в логе было видно, что пришло, а не
        // NaN/0.
        if (!found) {
          log(`streamdock: слот ${JSON.stringify(raw)} вне диапазона доски`, 'warn');
          return { empty: true };
        }
        if (found.stale) {
          log(`streamdock: слот ${slot} — неизвестная версия ${JSON.stringify(version)}, окно не поднято`, 'warn');
          return { httpStatus: 409, error: 'unknown version' };
        }
        if (found.empty) {
          log(`streamdock: слот ${slot} пуст`, 'warn');
          return { empty: true };
        }
        // Клавиша ряда группы (меню «ещё» открыто): меню закрывается сразу, до
        // подъёма окна, — как у пункта меню. Средний ряд возвращается обычным.
        if (found.nav) answers?.leaveMenu(`нажата сессия группы в слоте ${slot}`);
        // Активен Answer или `slotOpens: answer` — сессия открывается в Answer,
        // окно терминала не поднимается. Канал не ответил: при активном Answer —
        // 502, из другого окна — поднимаем терминал, как при `window`.
        const inAnswer = Boolean(answerWindow?.active());
        if (inAnswer || (config?.streamdock?.slotOpens === 'answer' && picker)) {
          const sent = await picker.send({ open: 'answers', id: found.id });
          if (sent.ok) {
            log(`streamdock: слот ${slot} — в Answer сессия ${found.id}`);
            return { pressed: true };
          }
          log(`streamdock: слот ${slot} — Answer не открыт: ${sent.reason}`, 'warn');
          if (inAnswer) return { httpStatus: 502, error: 'picker unavailable' };
        }
        await claude['claude-focus']({ id: found.id });
        // Удачное нажатие тоже оставляет след: без этой строки в логе видны были бы
        // только промахи, а разбираться приходится именно с тем, какая кнопка какую
        // сессию подняла. По http строка пути сюда не доходит вовсе: ветка
        // нажатия в http-server.js отвечает раньше общего `POST <url>`.
        log(`streamdock: слот ${slot} — поднята сессия ${found.id}`);
        // id сессии — только в журнал. Ответ уходит по http без авторизации, а
        // живой sessionId head открывает второй проход session-new (каталог под
        // childCwdRoot): выдавать его каждому, кто нажмёт слот, нельзя.
        return { pressed: true };
      }),
      {
        // Окно ограничения — на слот, а не на команду целиком: кнопок на доске
        // пять, и жест «ткнул не туда, тыкаю в соседнюю» тут обычен. Общее окно
        // съедало бы исправление, а обратной связи у человека нет — 429 уходит в
        // консоль плагина. Дребезг одной и той же кнопки ловится по-прежнему.
        keyOf: (payload) => String(slotFromPayload(payload)),
        onDrop: (payload) => log(`claude-dock-press ${payload} — отброшено, не чаще раза в секунду`, 'warn'),
      },
    ),
    // Непрочитанное зажигает и кнопку окна на панели задач — у review и idle,
    // даже просмотренных (Стас 16.11: «синхронизация на оба состояния»).
    'claude-session-unread': withRefresh(async (payload) => {
      const result = await claude['claude-session-unread'](payload);
      const { id } = parseIdPayload(payload);
      if (id) taskbar?.markUnread(id);
      return result;
    }),
    // «Mark seen» / Shift+клик в ccfzf-picker и `claude-wt session seen`
    // агента: сессию отпустили, не открывая окна. Гаснет кнопка окна на
    // панели задач (её держит служба, src/mqtt/taskbar.js) — всегда, даже если
    // слота здесь нет, — а демон ставит focusedAt «сейчас» и снимает unreadAt
    // (решение head 22.11): иначе отметка агента «непросмотрено» в пикере
    // ничем, кроме фокуса окна, не снималась бы. Окно не поднимается.
    'claude-session-seen': withRefresh(async (payload) => {
      const { id } = parseIdPayload(payload);
      if (!id) return { ok: false, reason: 'no id' };
      taskbar?.dismiss(id);
      // Самозакрытая сессия (очередь Answer): слота здесь может не быть, и отказ
      // демона «unknown session» не должен дойти до пикера.
      const closed = closedAnswers?.markSeen(id);
      const result = await claude['claude-session-seen'](payload);
      return closed && !result.ok ? { ok: true } : result;
    }),
    // Набор сессий от ccfzf-picker для мигания жёлтым перед остыванием кеша
    // промпта: `{warnMin, sessions: [{id, cacheAt}]}`. Мигает служба панели
    // задач (src/mqtt/taskbar.js), она же отсчитывает сроки. В журнал — только
    // число сессий: пикер повторяет набор раз в пять минут.
    async 'claude-cache-warn'(payload) {
      const count = taskbar?.cacheWarn(payload) ?? 0;
      log(`claude-wt cache warn: ${count} session(s)`);
      return { ok: true, count };
    },
    // Явная иконка и значок окна сессии из claude-wt CLI (хранилище и служба
    // иконок — у service.js; без них команд нет).
    ...(sessionIcons ? sessionIconCommands({
      store: sessionIcons.store, icons: sessionIcons.icons, getCfg: () => winMan.getClaudeWtConfig(), log,
    }) : {}),
    // Прятание кнопок погашенных сессий (служба и хранилище — у service.js).
    ...(taskbarHide ? taskbarHideCommands({ store: taskbarHide.store, service: taskbarHide.service, bellMail, log }) : {}),
    // Пауза входящих (наблюдатель — у service.js; без него команд нет).
    ...(inboxes ? inboxCommands({ inboxes }) : {}),
    // Озвучка вопросов (очередь и синтезатор — у service.js; без них команды нет).
    ...(say ? sayCommands({ queue: say.queue, getCfg: () => winMan.getClaudeWtConfig(), log }) : {}),
    ...bellMailCommands({ store: bellMail }),
    // Карточки-уведомления (память — у service.js; без неё команды нет).
    ...(notifyCards ? notifyCardCommands({ cards: notifyCards, log }) : {}),
    'claude-session-open': withRefresh(claude['claude-session-open']),
    'claude-session-new': claude['claude-session-new'],
    'claude-session-close-window': withRefresh(claude['claude-session-close-window']),
    // Открыть нового агента в каталоге из пикера: http /claude-wt/<id>-new,
    // MQTT <base>/claude-<id>-new.
    ...Object.fromEntries(openNewVendors().map((r) => [newCommandName(r), claude[newCommandName(r)]])),
    'claude-terminal': claude['claude-terminal'],
    'claude-project-type': claude['claude-project-type'],
    'claude-snapshot-restore': throttlePress(claude['claude-snapshot-restore'], {
      onDrop: (payload) => log(`claude-snapshot-restore ${payload} — отброшено, не чаще раза в секунду`, 'warn'),
    }),
    async 'claude-wt-restore'(payload) {
      const { restoreClaudeSessions } = await import('../claude-wt/restore.js');
      const body = typeof payload === 'string' ? JSON.parse(payload || '{}') : (payload ?? {});
      const res = await restoreClaudeSessions({ force: Boolean(body.force), sessionIds: body.sessionIds });
      // Счётчики вместо списков id — по той же причине, что у нажатия слота:
      // отказ restore при открытых сессиях перечислял бы все живые id, а это
      // пропуск для второго прохода session-new. Списки остаются в журнале.
      return { restored: res?.restored?.length ?? 0, skipped: res?.skipped?.length ?? 0 };
    },
  };

  // Нажатие на переключатель сессии в интерфейсе Home Assistant. Гасим до
  // перехода, а не после: focusWindowById() ходит в Windows и может
  // задуматься, а переключатель к этому моменту уже должен стоять правильно.
  const slotCount = config?.homeassistant?.slots ?? SLOT_COUNT_DEFAULT;
  for (let n = 1; n <= slotCount; n += 1) {
    map[`claude-slot-command:${n}`] = async () => {
      haExport.slotOff(n);
      await claude['claude-focus-slot']({ slot: n });
      haExport.refresh();
    };
  }

  return map;
}

export { buildCommandMap, SLOT_COUNT_DEFAULT };
