/**
 * Долгоживущая служба: роутер команд, http-транспорт и — когда брокер настроен —
 * mqtt-клиент с экспортом в Home Assistant.
 *
 * Процесс отдельный от демона claude-wt намеренно: http-сервер, поднятый
 * внутри демона, вешал событийный цикл через две-три минуты (см. src/lib/index.js).
 *
 * Поднимается **всегда**, даже без брокера, и это и есть суть правки. Раньше
 * функция выходила первой строкой при пустом W11M_MQTT_HOST, и вместе с mqtt не
 * заводились ни автопостановщик, ни сторож демона — хотя брокер обоим не нужен,
 * о чём тут же и написано ниже.
 */
import path from 'node:path';
import os from 'node:os';
import { createRouter } from '../commands/router.js';
import { redactPayload } from '../log-redact.js';
import { buildCommandMap } from '../commands/build.js';
import { createHaExport } from '../claude-wt/ha/export.js';
import { topics } from '../claude-wt/ha/discovery.js';
import { connectMqtt, readMqttSettings } from './client.js';
import { createLinkReporter } from './link.js';
import { createStatsPublisher } from './stats.js';
import { startAutoplacer } from './autoplacer.js';
import { startTaskbarState, TASKBAR_INTERVAL_MS } from './taskbar.js';
import { createBellQuietWriter } from './bell-quiet.js';
import { BELL_MAIL_FILE, createBellMailStore } from './bell-mail.js';
import { startWindowIcons } from './window-icons.js';
import { startTaskbarHide } from './taskbar-hide.js';
import { startBellChildren } from './bell-children.js';
import { createSessionIconStore } from '../claude-wt/session-icons.js';
import { createTaskbarHideStore, taskbarMarksFile } from '../claude-wt/taskbar-hide-store.js';
import { snoozeWakesFile } from '../claude-wt/snooze-wakes.js';
import { startDaemonWatchdog } from './daemon-watchdog.js';
import { startInboxes } from './telegram-inbox.js';
import { backgroundMarks } from '../commands/taskbar-hide-commands.js';
import { pauseLine } from '../claude-wt/inbox-pause-helpers.js';
import { startHttpServer } from '../http-server.js';
import { createSayQueue, createSapiSpeaker, createMediaPlayer } from '../claude-wt/say-queue.js';
import { createDock, SLOTS_REBUILD_MS } from '../claude-wt/dock/slots.js';
import { createChildIds } from '../claude-wt/child-ids.js';
import { createAnswers } from '../claude-wt/dock/answers.js';
import { createAnswersWait } from '../claude-wt/dock/answers-wait.js';
import { createAnswerWindow } from '../claude-wt/dock/answer-window.js';
import { createPickerPipe } from '../claude-wt/dock/picker-pipe.js';
import { createLoginRequests } from '../claude-wt/login-requests.js';
import { createSessionAnswers } from '../claude-wt/dock/session-answers.js';
import { createResumeAnswer } from '../claude-wt/dock/resume-answer.js';
import { createClosedAnswers } from '../claude-wt/dock/closed-answers.js';
import { createReplyGuard } from '../claude-wt/dock/reply-guard.js';
import { createWinInput } from '../claude-wt/dock/win-input.js';
import { createDashboard } from '../claude-wt/dashboard/index.js';
import { shareSessions } from '../claude-wt/view-helpers.js';
import { createWezterm } from '../claude-wt/wezterm-cli.js';
import { resolveZone } from '../claude-wt/head-zones.js';
import { startNetReads, keepMsFor } from '../claude-wt/net-reads.js';
import { createNotifyCards } from '../claude-wt/notify-cards.js';
import { createNotifyCardView, sessionClosed } from '../commands/notify-card-commands.js';

/**
 * Команды чужого модуля power из windows-mqtt.
 *
 * Подписка идёт на `<base>/#`, а база у power та же самая, что у окон (см.
 * windows-mqtt/src/helpers.js: opts.base для power наследуется от windows).
 * Обработчиков этим командам здесь взяться неоткуда и не должно: усыпляет и
 * перезагружает машину windows-mqtt. Список явный, а не молчаливый фильтр по
 * маске, — предупреждение «unknown command» на каждое засыпание забивало бы
 * лог, ради читаемости которого и заведено логирование входящих.
 */
const FOREIGN_COMMANDS = new Set(['sleep', 'restart', 'restart_restore', 'shutdown']);
// Команды только для http: release выключает прятание кнопок до перезапуска
// службы, и публикация в `<base>/claude-taskbar-release` (retained — на каждом
// старте) делала бы это молча. Зовёт его трей через CLI, по http.
// Пауза входящих — по той же причине: retained-сообщение на `<base>/#`
// повторяло бы её на каждом старте службы, а пауза обязана не переживать
// перезапуск.
const HTTP_ONLY_COMMANDS = new Set([
  'claude-taskbar-release', 'inbox-pause', 'inbox-resume', 'inbox-status',
  // Озвучку шлёт только `claude-wt say` по http: второй дороги не нужно.
  'claude-say',
  // Карточки — тоже только http: retained-сообщение вешало бы старую заново.
  'claude-notify-card',
  'claude-bell-mail',
]);

function startService({
  winMan, config, log, env = process.env,
  // Служебная строка для трея — в stdout без префикса `[mqtt]`: трей узнаёт
  // её по началу строки (`mqtt_link::parse_line`).
  writeLink = (line) => process.stdout.write(`${line}\n`),
  listPanes,
  bellMailFile = path.join(os.homedir(), BELL_MAIL_FILE),
  wakesFile = snoozeWakesFile(),
  autoExtendFile = path.join(path.dirname(snoozeWakesFile()), 'auto-extend.json'),
}) {
  // Первым делом: часть служб ниже делает первый тик прямо при создании.
  const netReads = startNetReads({ log, keepMs: keepMsFor(config) });
  const link = createLinkReporter(writeLink);
  const settings = readMqttSettings(env, log);
  // Единственный объект конфига на всю службу: команда reload перезаписывает
  // его содержимое на месте, поэтому подменять ссылку никому нельзя.
  const withBase = settings ? { ...config, base: settings.base } : { ...config };

  let client = null;
  const publish = (topic, payload, opts) => client?.publish(topic, String(payload), opts ?? {});

  // Без брокера публиковать некуда: HA-экспорт и статистика молчат, а notify
  // уходит в лог — человеку он всё равно приезжает уведомлением через брокер.
  const notify = settings
    ? (message) => publish(settings.notifyTopic, message)
    : (message) => log(`notify: ${message}`);
  const publishDone = settings
    ? (command) => publish(`${settings.base}/${command}/done`, '1')
    : () => {};

  // Заглушка той же формы, что стояла в http-server.js, — и она законна ровно
  // потому, что брокера нет: слоты спрашивает единственная команда
  // claude-focus-slot, а приходит она с панели openHASP, то есть по MQTT.
  // Кто ребёнок — один экземпляр на экспорт в Home Assistant, доску и кнопки
  // панели задач: одно правило и одно чтение каталога. В тихих режимах звонка
  // конец хода ребёнка нигде не горит «непросмотренным».
  const childIds = createChildIds({ winMan, log });
  const haExport = settings
    ? createHaExport({ winMan, publish, log, config: withBase, childIds })
    : { slots: () => [], slotOff: () => {}, refresh: () => {} };

  // Список сессий у доски, ответов пикера и дашборда общий (`shareSessions`).
  const listWinMan = { ...winMan, claudeWtSessions: shareSessions((opts) => winMan.claudeWtSessions(opts)) };

  // Доска StreamDock: физические кнопки с картинками сессий. Брокер ей не
  // нужен — ровно как http-транспорту, автопостановщику и сторожу демона.
  // Блока `streamdock` в конфиге нет — доски нет, и роутов у сервера тоже.
  // Погашенных сессий на ней нет; кто погашен, знает служба кнопок панели
  // задач — она заводится ниже, отсюда замыкание.
  // Долгий опрос слотов (`GET /claude-wt/slots?wait=`): кадр собирается не
  // чаще раза в 2 с (он читает сеть и `getWindows()`), смена меню «ещё» будит
  // ждущих сразу — после ответа на переход, не внутри него.
  let slotsWait = null;
  let answersWait = null;
  // Окно Answer пикера (ADR 0007): вид от него и канал обратно к нему.
  const answerWindow = createAnswerWindow({
    winMan,
    onChange: () => { answersWait?.poke(); slotsWait?.poke(); },
  });
  const picker = createPickerPipe();
  const dock = createDock({
    winMan: listWinMan, config: withBase, log,
    childIds,
    dimmedIds: () => taskbarHide.dimmedSessions(),
    snoozedIds: () => taskbar.snoozedIds(),
    autoExtendIds: () => taskbar.autoExtendIds(),
    wokenUnreadAt: (id) => taskbar.wokenUnreadAt(id),
    answerId: () => answerWindow.active()?.id ?? null,
    onChange: () => setImmediate(() => slotsWait?.poke()),
  });
  slotsWait = dock ? createAnswersWait({
    frame: () => dock.frame(), checkMs: SLOTS_REBUILD_MS, rebuildMs: SLOTS_REBUILD_MS,
  }) : null;
  // Кнопки ответов на вопросы агента — на той же доске и под тем же блоком
  // конфига. Печатают в терминал, поэтому их пути открыты только этой машине.
  // «Ждёт меня» поднимает окно тем же путём, что нажатие слота
  // (`claude-focus`), но без открытия закрытой сессии (`raiseOnly`). Роутер
  // заводится ниже, отсюда замыкание.
  const focusSession = async (id) => {
    const res = await router.dispatch('claude-focus', { id, raiseOnly: true });
    return res.ok ? (res.result ?? { ok: false, reason: 'нет ответа' }) : { ok: false, reason: res.error };
  };
  // Буфер обмена (`копир.`) и комбинация диктовки — через PowerShell, без
  // нативных зависимостей (dock/win-input.js).
  // Долгий опрос кнопок ответов (`GET /claude-wt/answers?wait=`): плагин ждёт
  // смены кадра, а не опрашивает раз в 2 с. Таймеры только пока кто-то ждёт.
  const replyGuard = createReplyGuard();
  const answers = dock ? createAnswers({
    winMan, wezterm: createWezterm(), log, dock, focus: focusSession, input: createWinInput(), replyGuard,
    onChange: () => answersWait?.poke(),
    answerWindow, picker,
    // Ответы пикера заводятся ниже, отсюда замыкание.
    unread: () => sessionAnswers.waiting().length,
  }) : null;
  answersWait = answers ? createAnswersWait({
    frame: () => answers.frame(),
    activeWindowId: () => winMan.getActiveWindowId(),
  }) : null;
  // Ответы из пикера по sessionId (GET/POST /claude-wt/session-answers): от
  // блока `streamdock` не зависят — пикеру доска не нужна. Ждущие — по тем же
  // правилам, что у доски (дети, погашенные); служба кнопок панели задач
  // заводится ниже, отсюда замыкание.
  // Итоги самозакрытых сессий в той же очереди; «прочитано» — по
  // `claude-session-seen`, его ставит и сам роутер.
  const closedAnswers = createClosedAnswers({
    winMan, log, childIds,
    snoozedIds: () => taskbar.snoozedIds(),
  });
  // Одна защита от второго окна на session-open и на Send по закрытой сессии.
  const opening = new Map();
  const sessionAnswers = createSessionAnswers({
    winMan: listWinMan, wezterm: createWezterm(), log, replyGuard,
    childIds, closed: closedAnswers,
    // Отметки скрытого запуска заводятся ниже, вместе с прятанием кнопок, отсюда замыкание.
    resume: createResumeAnswer({ winMan, opening, markBackground: (...args) => markBackground(...args) }),
    dimmedIds: () => taskbarHide.dimmedSessions(),
    snoozedIds: () => taskbar.snoozedIds(),
    autoExtendIds: () => taskbar.autoExtendIds(),
    wokenUnreadAt: (id) => taskbar.wokenUnreadAt(id),
    // Роутер отказ не бросает, а пишет в лог сама команда.
    markSeen: (id) => router.dispatch('claude-session-seen', { id }),
  });
  // Дашборд агентов в браузере (GET /claude-wt/dashboard). От блока
  // `streamdock` не зависит: страница нужна и без доски.
  // Служба кнопок панели задач (ниже) хранит snooze пикеров — отсюда замыкание.
  const dashboard = createDashboard({
    winMan: listWinMan, log, config: withBase,
    snoozedIds: () => taskbar.snoozedIds(),
    autoExtendIds: () => taskbar.autoExtendIds(),
  });

  // Кнопки окон WezTerm на панели задач (прогресс и подсветка по состоянию
  // агента) — wt рисует их сам, WezTerm не умеет. Брокер не нужен. Заводится
  // до роутера: команда `claude-session-seen` гасит подсветку через него.
  // Тот же тик пишет и список тихих окон для звонка WezTerm
  // (%USERPROFILE%\.wezterm-bell-quiet): состояние агентов окон у него уже есть.
  let bellMailSnapshot = { at: 0, titles: new Map() };
  const bellMail = createBellMailStore({
    file: bellMailFile, log, listPanes,
    resolveTitles: () => Date.now() - bellMailSnapshot.at <= 2 * TASKBAR_INTERVAL_MS
      ? bellMailSnapshot.titles : new Map(),
  });
  const taskbarHideStore = createTaskbarHideStore({ file: taskbarMarksFile() });
  const taskbar = startTaskbarState({
    taskbarHideStore,
    winMan, log, bellQuiet: createBellQuietWriter({ log }), childIds,
    wakesFile,
    autoExtendFile,
    onWakesChange: () => {
      dock?.refreshWaiting();
      answers?.invalidateUnread();
      answersWait?.poke();
      slotsWait?.poke();
    },
    onAutoExtendChange: () => {
      slotsWait?.poke();
    },
    onBellMailTitles: titles => {
      bellMailSnapshot = { at: Date.now(), titles };
      void bellMail.refresh();
    },
  });

  // Явные иконки и значки окон сессий (claude-wt window icon|badge): одно
  // хранилище на маршруты и службу иконок. Маршрут пишет его сам, а службу
  // лишь подталкивает — она заводится ниже, отсюда замыкание.
  const sessionIconStore = createSessionIconStore({ file: path.resolve(process.cwd(), 'data', 'session-icons.json') });
  let windowIcons = null;

  // Кнопки окон погашенных сессий прячутся с панели задач: набор от пикера и
  // явные отметки claude-wt CLI. Вернувшаяся кнопка новая — значок и полоса
  // ставятся ей заново (resync). Порядок нагружен: стартовый addTab всем окнам
  // терминалов должен пройти до первого тика иконок, иначе кнопка, оставленная
  // спрятанной убитым процессом, вернулась бы без значка, а `applied` иконок
  // считал бы его поставленным. `windowIcons` здесь ещё null — отсюда `?.`.
  const taskbarHide = startTaskbarHide({
    winMan, log, notify, store: taskbarHideStore, childIds,
    onShown: (ids) => {
      windowIcons?.resync(ids);
      taskbar.resync(ids);
    },
    // Мигающая перед остыванием кеша или после snooze кнопка не прячется и возвращается сразу.
    isBlinking: (id) => taskbar.isBlinking(id),
    // Страховка на случай устаревшего набора от пикера после пробуждения snooze.
    wokenAt: (id) => taskbar.wokenAt(id),
    // Отложенную пикером скрытую сессию прячем и при развёрнутом окне.
    snoozedIds: () => taskbar.snoozedIds(),
  });

  // Входящие (Telegram, почта): брокер не нужен и им. Заводится всегда, а включается
  // ключом `enabled` у элемента `claudeWt.inboxes` (telegram — элемент
  // `name: telegram`) — конфиг читается на каждом проходе. Заводится до
  // роутера: команды паузы (`inbox-pause|resume|status`) зовут его. Строка
  // состояния для трея пишется при каждой смене паузы и один раз на старте:
  // трей, переживший службу, иначе показал бы старую паузу.
  const { markBackground } = backgroundMarks({ store: taskbarHideStore, service: taskbarHide });
  const inboxes = startInboxes({ winMan, log, deps: { onPause: (state) => writeLink(pauseLine(state)), markBackground } });
  writeLink(pauseLine({ paused: false, until: null }));

  // Озвучка вопросов (`claude-wt say` → /claude-wt/say): очередь без
  // наложений; готовое аудио играет WPF MediaPlayer, запасной синтез —
  // встроенный TTS Windows (System.Speech) на этой машине.
  const sayQueue = createSayQueue({ speaker: createSapiSpeaker(), player: createMediaPlayer(), log });

  // Карточки-уведомления агентов: клавиша доски и скин Rainmeter, живут в
  // памяти службы. Доска и брокер им не нужны.
  const notifyCards = createNotifyCards({ isClosed: sessionClosed(winMan) });
  const notifyCard = createNotifyCardView({ cards: notifyCards, getCfg: () => winMan.getClaudeWtConfig(), log });

  const router = createRouter(buildCommandMap({
    winMan, config: withBase, log, notify, haExport, publishDone, dock, answers, taskbar,
    sessionIcons: { store: sessionIconStore, icons: () => windowIcons },
    taskbarHide: { store: taskbarHideStore, service: taskbarHide },
    inboxes,
    say: { queue: sayQueue },
    notifyCards,
    answerWindow, picker,
    bellMail,
    closedAnswers,
    opening,
  }));

  // Брокер этим троим не нужен, и ждать подключения они не должны: расстановка
  // окон при открытии работает и с лежащим брокером, сторож демона тем более —
  // он про поломку, которая случается сама по себе, — а http-транспорт и есть
  // причина, по которой служба теперь поднимается без брокера вовсе.
  const httpServer = startHttpServer({
    router, port: config?.httpPort ?? 9722, log, dock, answers, answersWait, dashboard, sessionAnswers, slotsWait,
    // Без доски виду некуда: пикер получает 404 и молчит.
    answerWindow: dock ? answerWindow : null,
    notifyCard,
    // Вход на сайт: очередь просьб агентов к окну пикера (ADR 0008).
    loginRequests: createLoginRequests({ sendToPicker: (message) => picker.send(message), log }),
    // Пикер двигает своё окно сам и DPI-aware: ему физические пиксели.
    zoneRect: (zone) => resolveZone(zone, { physical: true }),
  });
  httpServer.once('listening', () => {
    void bellMail.start().then(armed => { if (armed) taskbar.tick(); });
  });
  const autoplacer = startAutoplacer({ winMan, config: withBase, log });
  const daemonWatchdog = startDaemonWatchdog({ winMan, log, notify });
  // Иконки окон claude: сессия — иконка проекта, head — она же и значок head
  // на кнопке панели задач (или вместо иконки, headMode: icon). Окнам и wt, и
  // WezTerm; держит их этот процесс.
  windowIcons = startWindowIcons({ winMan, log, store: sessionIconStore });
  // Список окон дочерних сессий для звонка WezTerm в режиме `no children`
  // (%USERPROFILE%\.wezterm-bell-children, читает wezterm.lua). Отдельно от
  // иконок: те выключаются своим ключом, а звонок от них не зависит.
  const bellChildren = startBellChildren({ winMan, log });

  const stats = settings ? createStatsPublisher({ winMan, publish, log, config: withBase }) : null;

  if (!settings) {
    // Причину непонятого адреса или корня readMqttSettings уже написала выше.
    log('MQTT: брокер не настроен (W11M_MQTT_HOST или W11M_MQTT_BASE не заданы или не разобраны) — работаем только по http', 'warn');
    link.off();
  }

  if (settings) {
    client = connectMqtt({
      settings,
      log,
      link,
      // Завещание брокеру: единственный способ снять доступность при падении,
      // kill и перезагрузке — stop() в этих случаях не зовут вовсе, а `online` и
      // все состояния слотов публикуются retained.
      will: {
        topic: topics(settings.base).availability,
        payload: 'offline',
        retain: true,
        qos: 0,
      },
      onCommand: async (command, payload, topic) => {
        // Раньше входящее не логировал никто: Rust-клиент, писавший каждое
        // сообщение в файл трея, удалён, а обработчики windows-mqtt со своим
        // `< topic: message` остались в том проекте. Нажатие на панели, которое
        // ничего не сделало, не оставляло следа нигде.
        // Промпт `terminal-prompt` — длиной и началом (`redactPayload`).
        log(`< ${topic ?? command}: ${redactPayload(payload)}`);
        if (FOREIGN_COMMANDS.has(command)) return;
        if (HTTP_ONLY_COMMANDS.has(command)) {
          log(`MQTT ${command}: только по http — пропущено`, 'warn');
          return;
        }
        const res = await router.dispatch(command, payload);
        if (!res.ok) log(`MQTT ${command}: ${res.error}`, 'warn');
      },
    });

    // Статистика заводится по подключению, а не при старте процесса: первый её
    // замер уходил бы в клиент без соединения. start() у обоих идемпотентен —
    // подключений за жизнь службы много, а таймер должен остаться один.
    client.on('connect', () => {
      haExport.start();
      stats.start();
    });
  }

  let shutdown;
  async function stopService() {
    const mailStopped = bellMail.stop();
    try {
      haExport.stop?.();
      stats?.stop();
      autoplacer.stop();
      daemonWatchdog.stop();
      inboxes.stop();
      sayQueue.clear();
      taskbarHide.stop();
      taskbar.stop();
      windowIcons.stop();
      bellChildren.stop();
      client?.end(true);
      // Висящие долгие опросы получают 304 сразу, иначе close() ждал бы их до 10 с.
      answersWait?.stop();
      slotsWait?.stop();
      httpServer.close();
      netReads.stop();
    } finally {
      await mailStopped;
    }
  }
  return {
    stop: () => { shutdown ??= stopService(); return shutdown; },
    httpPort: () => httpServer.address()?.port ?? 0,
    mqttConnected: () => Boolean(client?.connected),
    haExport: () => haExport,
  };
}

export { startService, FOREIGN_COMMANDS, HTTP_ONLY_COMMANDS };
