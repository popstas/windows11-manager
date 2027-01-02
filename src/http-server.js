/**
 * HTTP-транспорт поверх той же карты команд, что и MQTT.
 *
 * Роутер приходит снаружи, а не строится здесь: раньше слушатель поднимался
 * отдельным процессом и потому строил свой, с заглушкой слотов. Теперь он
 * живёт внутри служебного процесса и обязан разбирать команды тем же роутером,
 * что и MQTT, — иначе `claude-focus-slot` с панели молча не находил бы сессию.
 *
 * `port: 0` — «любой свободный»: так тесты поднимают слушатель, не занимая
 * настоящий порт. Настоящий порт всегда спрашивать у `address()`, а не у
 * аргумента.
 */
import http from 'node:http';
import { DROPPED } from './commands/press-throttle.js';
import { redactBody } from './log-redact.js';
import { MAX_WAIT_MS, WAIT_HEADER } from './claude-wt/dock/answers-wait.js';
import { SLOTS_WAIT_HEADER } from './claude-wt/dock/slots.js';
import { MAX_SAY_BODY_BYTES } from './claude-wt/say-helpers.js';
import { openNewVendors, newCommandName, newRoute } from './claude-wt/vendors.js';

const ROUTES = {
  '/place': 'place',
  '/placeAll': 'placeAll',
  '/store': 'store',
  '/restore': 'restore',
  '/clear': 'clear',
  '/open': 'open',
  '/focus': 'focus',
  '/desktop': 'desktop',
  '/reload': 'reload',
  '/autoplace': 'autoplace',
  '/claude-wt/restore': 'claude-wt-restore',
  '/claude-wt/focus': 'claude-focus',
  '/claude-wt/session-open': 'claude-session-open',
  '/claude-wt/session-new': 'claude-session-new',
  '/claude-wt/close-window': 'claude-session-close-window',
  // `/claude-wt/<id>-new` → `claude-<id>-new` по агентам таблицы с `openNew`.
  ...Object.fromEntries(openNewVendors().map((r) => [newRoute(r), newCommandName(r)])),
  '/claude-wt/session-unread': 'claude-session-unread',
  '/claude-wt/session-seen': 'claude-session-seen',
  '/claude-wt/cache-warn': 'claude-cache-warn',
  '/claude-wt/snapshot-restore': 'claude-snapshot-restore',
  '/claude-wt/place': 'claude-place',
  '/claude-wt/terminal': 'claude-terminal',
  '/claude-wt/project-type': 'claude-project-type',
  '/claude-wt/window-icon': 'claude-window-icon',
  '/claude-wt/window-badge': 'claude-window-badge',
  '/claude-wt/window-icons': 'claude-window-icons',
  '/claude-wt/taskbar-hide': 'claude-taskbar-hide',
  '/claude-wt/window-taskbar': 'claude-window-taskbar',
  '/claude-wt/taskbar-show-all': 'claude-taskbar-show-all',
  '/claude-wt/taskbar-release': 'claude-taskbar-release',
  '/claude-wt/bell-mail': 'claude-bell-mail',
  '/claude-wt/say': 'claude-say',
  '/claude-wt/notify-card': 'claude-notify-card',
  '/inbox/pause': 'inbox-pause',
  '/inbox/resume': 'inbox-resume',
  '/inbox/status': 'inbox-status',
};

/**
 * Команды, открытые только этой машине (`isLocalRequest`): пауза входящих
 * меняет поведение службы, а порт открыт в сеть без авторизации.
 */
const LOCAL_ONLY_COMMANDS = new Set(['inbox-pause', 'inbox-resume', 'inbox-status']);

/**
 * Предел тела по команде. Озвучка везёт аудио в base64 (до 5 МБ после
 * декодирования), почта передаёт несколько UUID и хеш. При превышении
 * предела остаток тела не копится в памяти и сразу приходит ответ 413.
 */
const BODY_LIMITS = {
  'claude-say': MAX_SAY_BODY_BYTES, 'claude-bell-mail': 8 * 1024, 'claude-notify-card': 4 * 1024,
};

function routeToCommand(url) {
  const clean = String(url ?? '').replace(/\/+$/, '') || '/';
  return ROUTES[clean] ?? null;
}

/**
 * Пути доски StreamDock. Отдельно от `ROUTES` и не через `routeToCommand`:
 * там точное совпадение пути с командой, а здесь в пути стоит номер слота, и
 * картинка вообще не команда — у неё тело ответа, а не результат роутера.
 */
const SLOT_IMAGE = /^\/claude-wt\/slot\/(\d+)\.svg$/;
const SLOTS = /^\/claude-wt\/slots$/;
const SLOT_PRESS = /^\/claude-wt\/slot\/(\d+)\/press$/;

/**
 * Дашборд агентов: готовая HTML-страница дерева сессий для браузера в локалке.
 * Открыт всем, как и картинки слотов: имена сессий в них уже видны, нового
 * наружу страница не отдаёт (спека 2026-12-02-agents-dashboard-design.md).
 */
const DASHBOARD = '/claude-wt/dashboard';

/**
 * Карточки-уведомления (docs/rules/notify-card.md): клавиша доски, нажатие на
 * неё и строки для скина Rainmeter. Открыты всем, как картинки и нажатие
 * слотов. Сама карточка приходит через `ROUTES`.
 */
const NOTIFY_CARD_KEY = '/claude-wt/notify-card/key';
const NOTIFY_CARD_PRESS = '/claude-wt/notify-card/press';
const NOTIFY_CARD_DESKTOP = '/claude-wt/notify-card/desktop';

/**
 * Кнопки ответов доски: печатают в терминал и нажимают Enter, поэтому
 * открыты только этой машине (`isLocalRequest`). Доступ проверяется по
 * префиксу, раньше разбора пути: новый путь под ним закрыт сразу.
 */
const ANSWERS = '/claude-wt/answers';
const ANSWER_PRESS = /^\/claude-wt\/answers\/(\d+)\/press$/;
const ANSWER_RESULT = `${ANSWERS}/result`;
// Меню «ещё…»: без `slot` — открыть или закрыть для активного окна, со
// `slot=N&v=<версия слотов>` — открыть для сессии слота (долгое нажатие).
const ANSWER_MORE = `${ANSWERS}/more`;

/**
 * Ответы из пикера по sessionId (ccfzf-picker, режим ответов,
 * dock/session-answers.js): `GET ?id=` — кадр сессии (без id — самой давней
 * ждущей), `POST /press` с телом `{id, version, picks, notes?, entry?}` — ответ,
 * `GET /waiting` — только список ждущих для значка трея пикера.
 * `entry` — пункт истории ответов (`dock/answers-history.js`) или `live`.
 * `includeSeen=1` в query и `includeSeen: true` в теле добавляют в ждущие уже
 * просмотренные; другие значения — как без флага. `hwnd=N` у GET без `id` —
 * сначала сессия этого окна; не целое положительное — как без него. Печатают в
 * терминал, поэтому только этой машине (`isLocalRequest`), доступ — по
 * префиксу, как у кнопок доски. От блока `streamdock` не зависят.
 */
const SESSION_ANSWERS = '/claude-wt/session-answers';
const SESSION_ANSWERS_PRESS = `${SESSION_ANSWERS}/press`;
const SESSION_ANSWERS_WAITING = `${SESSION_ANSWERS}/waiting`;
// Тело нажатия — id, версия, пары `{n, letter}` и `notes` до 8000 UTF-16:
// с запасом на 6 байт на символ (`\uXXXX` у ASCII-кодировщика) и конверт.
const SESSION_ANSWERS_BODY_LIMIT = 64 * 1024;

// Вид окна Answer от пикера этой машины (ADR 0007, dock/answer-window.js).
// Тело проверяет `accept`; в лог оно не пишется.
const ANSWER_WINDOW = '/claude-wt/answer-window';
const ANSWER_WINDOW_BODY_LIMIT = 4 * 1024;
// Прямоугольник зоны FancyZones в физических пикселях: пикер ставит туда своё
// окно сам. Только с этой машины.
const ZONE_RECT = '/claude-wt/zone-rect';

/**
 * Вход на сайт (ADR 0008, docs/rules/login-requests.md, login-requests.js).
 * Просьбу, отмену, опрос и список сервисов шлёт CLI с другой машины; итог и сам
 * список — только пикер этой машины (`isLocalRequest`). Мимо роутера и мимо
 * журнала тел: в просьбе причина, а в тексте ошибки разбора JSON — кусок тела.
 */
const LOGIN = '/claude-wt/login';
const LOGIN_RESULT = `${LOGIN}/result`;
const LOGIN_SERVICES = `${LOGIN}/services`;
const LOGIN_BODY_LIMIT = 4 * 1024;

const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
const LOCAL_HOST = /^(127\.0\.0\.1|localhost)(:\d+)?$/i;

/**
 * Запрос с этой машины: адрес loopback и местный `Host`.
 *
 * Порт открыт в сеть без авторизации. Одного адреса мало: страница в браузере
 * на этой же машине через подмену DNS обращается к 127.0.0.1, но `Host` у неё
 * остаётся своим.
 */
function isLocalRequest({ remoteAddress, host }) {
  return LOOPBACK.has(remoteAddress) && LOCAL_HOST.test(host ?? '');
}

function cleanPath(url) {
  return String(url ?? '').split('?')[0].replace(/\/+$/, '') || '/';
}

const queryOf = (url) => new URLSearchParams(String(url ?? '').split('?').slice(1).join('?'));

/** Версия из `?v=`; `undefined` — её нет. Пустая строка — версия, а не её отсутствие. */
function pressVersion(url) {
  return queryOf(url).get('v') ?? undefined;
}

/** Совпал ли `If-None-Match` (список, возможно со слабыми `W/`) с версией. */
function etagMatches(header, version) {
  return String(header ?? '').split(',')
    .some((tag) => tag.trim().replace(/^W\//, '') === `"${version}"`);
}

/** Кадр доски с версией в ETag; та же версия у клиента — 304 без тела. */
function replyFrame(req, res, version, body, extra = {}) {
  const headers = { ETag: `"${version}"`, 'Cache-Control': 'no-store', ...extra };
  if (etagMatches(req.headers['if-none-match'], version)) {
    res.writeHead(304, headers);
    res.end();
    return;
  }
  res.writeHead(200, { ...headers, 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(body));
}

/**
 * Запросы кнопок ответов. `false` — путь или метод не наш, дальше он
 * разбирается как любой неизвестный.
 *
 * Исключения ловятся здесь: обработчик асинхронный, и необработанный отказ
 * уронил бы службу. Текст исключения — только в лог: в нём бывает путь с id
 * сессии.
 */
/**
 * Срок долгого опроса из `?wait=<мс>`; `0` — не ждать (параметра нет, он не
 * число или не больше нуля). Верхний предел ставит `answersWait`.
 */
function waitMs(url) {
  const raw = queryOf(url).get('wait');
  const ms = raw === null || raw.trim() === '' ? 0 : Number(raw);
  return Number.isFinite(ms) && ms > 0 ? ms : 0;
}

/**
 * Кадр с долгим опросом: `GET /claude-wt/answers` и `GET /claude-wt/slots`. С
 * `?wait=` и версией клиента, совпавшей с кадром, запрос ждёт смены кадра в
 * `waiter` (не дольше срока), иначе отвечает сразу, как прежде. Признак
 * (`header`) — на каждом ответе: по нему плагин узнаёт, что можно ждать, и без
 * него опрашивает раз в 2 с. `body` — тело ответа из кадра.
 *
 * Клиент ушёл, не дождавшись, — ждущий снимается, писать некуда.
 */
async function replyLongPoll(req, res, { frame, waiter, header, body = (f) => f }) {
  const extra = waiter ? { [header]: String(MAX_WAIT_MS) } : {};
  const shown = frame();
  const ms = waiter ? waitMs(req.url) : 0;
  if (!ms || !etagMatches(req.headers['if-none-match'], shown.version)) {
    replyFrame(req, res, shown.version, body(shown), extra);
    return;
  }
  const { promise, cancel } = waiter.wait(shown.version, Math.min(ms, MAX_WAIT_MS));
  res.on('close', cancel);
  const next = await promise;
  if (res.destroyed || res.writableEnded) return;
  // Срок вышел — 304 с той же версией, что прислал клиент.
  if (!next) replyFrame(req, res, shown.version, body(shown), extra);
  else replyFrame(req, res, next.version, body(next), extra);
}

const jsonReply = (res) => (status, body) => {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
};

async function handleAnswers(req, res, answers, log, answersWait = null) {
  const url = cleanPath(req.url);
  const json = jsonReply(res);
  if (!isLocalRequest({ remoteAddress: req.socket.remoteAddress, host: req.headers.host })) {
    json(403, { error: 'Forbidden' });
    return true;
  }
  try {
    if (req.method === 'GET' && url === ANSWERS) {
      await replyLongPoll(req, res, { frame: () => answers.frame(), waiter: answersWait, header: WAIT_HEADER });
      return true;
    }
    if (req.method === 'GET' && url === ANSWER_RESULT) {
      // Ответ ждёт конца печати, а служба в это время работает: ждёт только этот
      // запрос. Ушёл клиент — ничего не отменяется, печать идёт как шла, а
      // запись в закрытое соединение ошибкой не считается.
      const { status, body } = await answers.result(pressVersion(req.url));
      json(status, body);
      return true;
    }
    if (req.method === 'POST' && url === ANSWER_MORE) {
      const query = queryOf(req.url);
      const raw = query.get('slot');
      const slot = raw === null ? undefined : Number(raw);
      if (slot !== undefined && !(Number.isInteger(slot) && slot >= 1)) {
        json(400, { error: 'Bad slot' });
        return true;
      }
      // Тело не читается, как и у нажатия.
      const { status, body } = answers.more({ slot, version: pressVersion(req.url) });
      json(status, body);
      // Меню открылось или закрылось: висящие долгие опросы получают кадр сразу.
      answersWait?.poke();
      return true;
    }
    const key = req.method === 'POST' ? slotNumber(req.url, ANSWER_PRESS) : null;
    if (key === null || key < 1 || key > answers.count) return false;
    // Тело не читается: текст для терминала в запросе не приходит никогда.
    // `hold=1` — удержание клавиши (≥ 500 мс): у ответа на вопрос после
    // вставки включается диктовка, команда уходит с Enter, у прочих клавиш —
    // обычное нажатие.
    const hold = queryOf(req.url).get('hold') === '1';
    const { status, body } = await answers.press(key, pressVersion(req.url), { hold });
    json(status, body);
    // Принятое нажатие сменило версию: висящие долгие опросы получают кадр сразу.
    answersWait?.poke();
  } catch (e) {
    log(`${req.method} ${url}: ${e.message}`, 'error');
    // Ответ мог уйти до исключения (poke после json): второй writeHead бросил бы.
    if (!res.headersSent) json(500, { error: 'Internal error' });
  }
  return true;
}

/** `/claude-wt/session-answers*`: доступ, кадр и нажатие. */
async function handleSessionAnswers(req, res, sessionAnswers, log) {
  const url = cleanPath(req.url);
  const json = jsonReply(res);
  if (!isLocalRequest({ remoteAddress: req.socket.remoteAddress, host: req.headers.host })) {
    json(403, { error: 'Forbidden' });
    return;
  }
  try {
    if (req.method === 'GET' && url === SESSION_ANSWERS) {
      const query = queryOf(req.url);
      const hwnd = Number(query.get('hwnd'));
      json(200, await sessionAnswers.frame(query.get('id') || undefined, {
        includeSeen: query.get('includeSeen') === '1',
        entry: query.get('entry') || undefined,
        hwnd: Number.isSafeInteger(hwnd) && hwnd > 0 ? hwnd : undefined,
      }));
      return;
    }
    if (req.method === 'GET' && url === SESSION_ANSWERS_WAITING) {
      json(200, { waiting: sessionAnswers.waiting() });
      return;
    }
    if (req.method === 'POST' && url === SESSION_ANSWERS_PRESS) {
      let body;
      try {
        body = await readBody(req, SESSION_ANSWERS_BODY_LIMIT);
      } catch (e) {
        json(e.code === 'TOO_LARGE' ? 413 : 400, { error: e.code === 'TOO_LARGE' ? 'тело слишком большое' : 'тело не JSON' });
        return;
      }
      // Тело проверяет сам press(): только он знает вид кадра, а от него зависит причина отказа.
      const { status, body: out } = await sessionAnswers.press(body);
      json(status, out);
      return;
    }
    json(404, { error: 'Not found' });
  } catch (e) {
    log(`${req.method} ${url}: ${e.message}`, 'error');
    if (!res.headersSent) json(500, { error: 'Internal error' });
  }
}

/** `GET /claude-wt/zone-rect?monitor=M&position=P`: прямоугольник зоны. */
function handleZoneRect(req, res, zoneRect, log) {
  const json = jsonReply(res);
  if (!isLocalRequest({ remoteAddress: req.socket.remoteAddress, host: req.headers.host })) {
    json(403, { error: 'Forbidden' });
    return;
  }
  if (req.method !== 'GET') {
    json(405, { error: 'Method not allowed' });
    return;
  }
  const query = queryOf(req.url);
  const zone = {};
  for (const name of ['monitor', 'position']) {
    const raw = query.get(name) ?? '';
    if (!/^[1-9]\d*$/.test(raw)) {
      json(400, { ok: false, error: `${name} must be an integer from 1` });
      return;
    }
    zone[name] = Number(raw);
  }
  try {
    const { rect, error } = zoneRect(zone);
    if (rect) json(200, { ok: true, rect });
    else json(404, { ok: false, error });
  } catch (e) {
    log(`GET ${ZONE_RECT}: ${e.message}`, 'error');
    json(500, { error: 'Internal error' });
  }
}

async function handleAnswerWindow(req, res, answerWindow, log) {
  const json = jsonReply(res);
  if (!isLocalRequest({ remoteAddress: req.socket.remoteAddress, host: req.headers.host })) {
    json(403, { error: 'Forbidden' });
    return;
  }
  if (req.method !== 'POST') {
    json(405, { error: 'Method not allowed' });
    return;
  }
  try {
    let body;
    try {
      body = await readBody(req, ANSWER_WINDOW_BODY_LIMIT);
    } catch (e) {
      json(e.code === 'TOO_LARGE' ? 413 : 400, { error: e.code === 'TOO_LARGE' ? 'too large' : 'bad body' });
      return;
    }
    if (!answerWindow.accept(body)) {
      json(400, { error: 'bad body' });
      return;
    }
    res.writeHead(204);
    res.end();
  } catch (e) {
    log(`POST ${ANSWER_WINDOW}: ${e.message}`, 'error');
    if (!res.headersSent) json(500, { error: 'Internal error' });
  }
}

async function handleLogin(req, res, logins, log) {
  const url = cleanPath(req.url);
  const json = jsonReply(res);
  const fromPicker = url === LOGIN_RESULT || (url === LOGIN_SERVICES && req.method === 'POST');
  if (fromPicker && !isLocalRequest({ remoteAddress: req.socket.remoteAddress, host: req.headers.host })) {
    json(403, { ok: false, error: 'Forbidden' });
    return;
  }
  try {
    if (req.method === 'GET' && url === LOGIN_SERVICES) {
      json(200, { ok: true, services: logins.services() });
      return;
    }
    if (req.method === 'GET' && url === LOGIN) {
      const request = queryOf(req.url).get('request');
      if (request) json(200, { ok: true, ...logins.state(request) });
      else json(400, { ok: false, error: 'bad request' });
      return;
    }
    if (![LOGIN, LOGIN_RESULT, LOGIN_SERVICES].includes(url)) {
      json(404, { error: 'Not found' });
      return;
    }
    if (req.method !== 'POST') {
      json(405, { error: 'Method not allowed' });
      return;
    }
    let body;
    try {
      body = await readBody(req, LOGIN_BODY_LIMIT);
    } catch (e) {
      json(e.code === 'TOO_LARGE' ? 413 : 400, { ok: false, error: e.code === 'TOO_LARGE' ? 'too large' : 'bad body' });
      return;
    }
    let out;
    if (url === LOGIN_RESULT) out = logins.result(body);
    else if (url === LOGIN_SERVICES) out = logins.setServices(body);
    else out = body?.cancel === undefined ? logins.add(body) : logins.cancel(body);
    if (out.error) json(400, { ok: false, error: out.error });
    else json(200, { ok: true, ...out });
  } catch (e) {
    log(`${req.method} ${url}: ${e.name}`, 'error');
    if (!res.headersSent) json(500, { error: 'Internal error' });
  }
}

/** `false` — путь или метод не наш. */
async function handleNotifyCard(req, res, notifyCard, log) {
  const url = cleanPath(req.url);
  const get = req.method === 'GET' && (url === NOTIFY_CARD_KEY || url === NOTIFY_CARD_DESKTOP);
  if (!get && !(req.method === 'POST' && url === NOTIFY_CARD_PRESS)) return false;
  try {
    if (!get) {
      // Тело не читается, как и у нажатия слота.
      notifyCard.press();
      jsonReply(res)(200, { ok: true });
      return true;
    }
    const { type, body } = url === NOTIFY_CARD_KEY
      ? await notifyCard.key()
      : { type: 'text/plain; charset=utf-8', body: notifyCard.desktop() };
    res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-store' });
    res.end(body);
  } catch (e) {
    log(`${req.method} ${url}: ${e.message}`, 'error');
    if (!res.headersSent) jsonReply(res)(500, { error: 'Internal error' });
  }
  return true;
}

function slotNumber(url, re) {
  const match = re.exec(cleanPath(url));
  return match ? Number(match[1]) : null;
}

function readBody(req, limit = Infinity) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let tooLarge = false;
    req.on('data', (chunk) => {
      if (tooLarge) return;
      size += chunk.length;
      if (size > limit) {
        tooLarge = true;
        chunks.length = 0;
        const err = new Error('too large');
        err.code = 'TOO_LARGE';
        reject(err);
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (tooLarge) return;
      try {
        const raw = Buffer.concat(chunks).toString();
        resolve(raw ? JSON.parse(raw) : {});
      } catch (err) {
        reject(err);
      }
    });
    req.on('error', reject);
  });
}

function replyResult(res, log, url, result) {
  if (!result.ok) {
    log(`POST ${url}: ${result.error}`, 'error');
    res.writeHead(500, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: result.error }));
    return;
  }
  // Дребезг платы: `claude-place`/`claude-snapshot-restore`/`claude-dock-press`,
  // отброшенные press-throttle.js, доходят сюда как `ok: true, result: DROPPED`
  // — по MQTT это была просто тишина, а `200 {"ok":true}` был бы подтверждённым
  // успехом несделанного. Код 429 остаётся (пикер показывает его в статуслайне
  // по `error`), а тело несёт и общий для отказов вид `{ok:false, reason}` —
  // его читает CLI claude-wt агента.
  if (result.result === DROPPED) {
    log(`POST ${url}: отброшено ограничителем частоты`, 'warn');
    res.writeHead(429, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: false, reason: 'throttled', error: 'throttled' }));
    return;
  }
  // Отказ со своим кодом (400/403 у session-new): голове надо отличить
  // «каталог не в списке» от «служба упала». Ключ свой, а не `ok: false`,
  // чтобы ни один прежний обработчик не поменял ответ случайно.
  const status = result.result?.httpStatus;
  if (Number.isInteger(status) && status >= 400) {
    log(`POST ${url}: ${status} ${result.result.error}`, 'warn');
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: result.result.error }));
    return;
  }
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ ok: true, ...(result.result ?? {}) }));
}

function startHttpServer({
  router, port = 9722, log, dock = null, answers = null, answersWait = null, dashboard = null, sessionAnswers = null,
  slotsWait = null, answerWindow = null, notifyCard = null, zoneRect = null, loginRequests = null,
}) {
  const inDockRange = (n) => Boolean(dock) && Number.isInteger(n) && n >= 1 && n <= dock.count;
  const isAnswers = (url) => url === ANSWERS || url.startsWith(`${ANSWERS}/`);
  const server = http.createServer(async (req, res) => {
    // Первым делом, до любого другого разбора: здесь же проверка доступа.
    if (answers && isAnswers(cleanPath(req.url)) && await handleAnswers(req, res, answers, log, answersWait)) return;
    const reqPath = cleanPath(req.url);
    if (sessionAnswers && (reqPath === SESSION_ANSWERS || reqPath.startsWith(`${SESSION_ANSWERS}/`))) {
      await handleSessionAnswers(req, res, sessionAnswers, log);
      return;
    }
    if (answerWindow && reqPath === ANSWER_WINDOW) {
      await handleAnswerWindow(req, res, answerWindow, log);
      return;
    }
    if (zoneRect && reqPath === ZONE_RECT) {
      handleZoneRect(req, res, zoneRect, log);
      return;
    }
    if (notifyCard && await handleNotifyCard(req, res, notifyCard, log)) return;
    if (loginRequests && (reqPath === LOGIN || reqPath.startsWith(`${LOGIN}/`))) {
      await handleLogin(req, res, loginRequests, log);
      return;
    }

    const notFound = () => {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Not found' }));
    };

    // Кроме кнопок ответов (выше), GET здесь — только картинки слотов и
    // дашборд: роутер команд по ним не открывается — путь, не совпавший со
    // SLOTS, SLOT_IMAGE и DASHBOARD, падает ниже на прежнюю проверку метода и
    // получает 405, как и раньше.
    if (req.method === 'GET') {
      if (cleanPath(req.url) === DASHBOARD) {
        if (!dashboard) {
          notFound();
          return;
        }
        let html;
        try {
          html = dashboard.html();
        } catch (e) {
          log(`dashboard: страница не собрана — ${e.message}`, 'error');
          res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
          res.end('dashboard error');
          return;
        }
        // Страница перечитывает себя сама (`meta refresh`), и закэшированная
        // застыла бы на прошлом состоянии сессий.
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end(html);
        return;
      }
      if (SLOTS.test(cleanPath(req.url))) {
        if (!dock) {
          notFound();
          return;
        }
        // `?wait=` — долгий опрос (`slotsWait`); без него ответ сразу, как прежде.
        try {
          await replyLongPoll(req, res, {
            frame: () => dock.frame(),
            waiter: slotsWait,
            header: SLOTS_WAIT_HEADER,
            body: ({ version, slots }) => ({ version, count: dock.count, slots }),
          });
        } catch (e) {
          log(`GET /claude-wt/slots: ${e.message}`, 'error');
          if (!res.headersSent) {
            res.writeHead(500, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
            res.end(JSON.stringify({ error: 'Internal error' }));
          }
        }
        return;
      }
      const slot = slotNumber(req.url, SLOT_IMAGE);
      if (slot !== null) {
        const svg = inDockRange(slot) ? dock.svg(slot) : null;
        if (!svg) {
          notFound();
          return;
        }
        res.writeHead(200, {
          'Content-Type': 'image/svg+xml; charset=utf-8',
          // Плагин перечитывает картинку своим таймером, и закэшированная
          // кнопка застыла бы на прошлом состоянии сессии.
          'Cache-Control': 'no-store',
        });
        res.end(svg);
        return;
      }
    }

    if (req.method !== 'POST') {
      res.writeHead(405, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Method not allowed' }));
      return;
    }

    // Нажатие на кнопку доски. Номер берётся из пути, а тело не читается
    // вовсе: у кнопки плагина его может не быть, а пустой разбор ответил бы
    // 400 на исправное нажатие.
    const pressSlot = slotNumber(req.url, SLOT_PRESS);
    if (pressSlot !== null) {
      if (!inDockRange(pressSlot)) {
        notFound();
        return;
      }
      const v = pressVersion(req.url);
      const result = await router.dispatch('claude-dock-press', v === undefined ? { slot: pressSlot } : { slot: pressSlot, v });
      replyResult(res, log, req.url, result);
      return;
    }

    const command = routeToCommand(req.url);
    if (!command) {
      notFound();
      return;
    }
    // До чтения тела: чужому запросу не достаётся даже разбор.
    if (LOCAL_ONLY_COMMANDS.has(command)
      && !isLocalRequest({ remoteAddress: req.socket.remoteAddress, host: req.headers.host })) {
      res.writeHead(403, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Forbidden' }));
      return;
    }
    let body;
    try {
      body = await readBody(req, BODY_LIMITS[command]);
    } catch (err) {
      if (err.code === 'TOO_LARGE') {
        // Остаток тела читается вхолостую: клиент дошлёт и получит ответ, а
        // не обрыв соединения.
        log(`POST ${req.url}: тело больше ${BODY_LIMITS[command]} байт`, 'warn');
        res.writeHead(413, { 'Content-Type': 'application/json', Connection: 'close' });
        res.end(JSON.stringify({ ok: false, error: 'too large' }));
        return;
      }
      // Ответ 400 видит только тот, кто послал запрос; на машине, где сервер
      // работает, о битом теле не оставалось никакого следа.
      log(`POST ${req.url}: тело не разобрано — ${err.message}`, 'error');
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: err.message }));
      return;
    }
    log(`POST ${req.url}: ${JSON.stringify(redactBody(body))}`);
    const result = command === 'claude-bell-mail'
      ? await router.dispatch(command, body, { disconnected: () => res.destroyed || req.socket.destroyed })
      : await router.dispatch(command, body);
    replyResult(res, log, req.url, result);
  });

  // Без этого подписчика EADDRINUSE (осиротевший процесс прошлой версии,
  // чужая программа на 9722, второй экземпляр) — неперехваченное исключение:
  // src/index.js намеренно не ставит uncaughtException, и служба падает
  // целиком, роняя вместе с http-транспортом mqtt-клиент, HA-экспорт,
  // статистику, автопостановщик и сторож демона. Лог и жизнь дальше — пикер
  // получит отказ соединения (видимый человеку), а служба продолжит работать
  // по MQTT.
  server.on('error', (err) => log(`HTTP server: ${err.message}`, 'error'));
  server.listen(port, () => log(`HTTP server listening on port ${server.address().port}`));
  return server;
}

export { startHttpServer, routeToCommand, isLocalRequest, ROUTES };
