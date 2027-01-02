import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import http from 'node:http';
import net from 'node:net';
import { startHttpServer, routeToCommand, isLocalRequest } from './http-server.js';
import { createAnswersWait } from './claude-wt/dock/answers-wait.js';
import { DROPPED } from './commands/press-throttle.js';
import { MAX_SAY_BODY_BYTES } from './claude-wt/say-helpers.js';
import { createLoginRequests } from './claude-wt/login-requests.js';

describe('routeToCommand', () => {
  it('переводит путь в команду', () => {
    expect(routeToCommand('/place')).toBe('place');
    expect(routeToCommand('/placeAll')).toBe('placeAll');
    expect(routeToCommand('/store')).toBe('store');
    expect(routeToCommand('/desktop')).toBe('desktop');
  });

  it('терпит хвостовую косую черту', () => {
    expect(routeToCommand('/store/')).toBe('store');
  });

  it('знает вложенный путь claude-wt', () => {
    expect(routeToCommand('/claude-wt/restore')).toBe('claude-wt-restore');
    expect(routeToCommand('/claude-wt/session-open')).toBe('claude-session-open');
    expect(routeToCommand('/claude-wt/session-seen')).toBe('claude-session-seen');
    expect(routeToCommand('/claude-wt/cache-warn')).toBe('claude-cache-warn');
  });

  it('«Открыть в codex» и «Open in Antigravity» — свои маршруты, session-open прежний', () => {
    expect(routeToCommand('/claude-wt/codex-new')).toBe('claude-codex-new');
    expect(routeToCommand('/claude-wt/agy-new')).toBe('claude-agy-new');
    expect(routeToCommand('/claude-wt/session-open')).toBe('claude-session-open');
  });

  it('«Close window» разорванной сессии — свой маршрут', () => {
    expect(routeToCommand('/claude-wt/close-window')).toBe('claude-session-close-window');
  });

  it('новая сессия для head-session — свой маршрут, не session-open', () => {
    expect(routeToCommand('/claude-wt/session-new')).toBe('claude-session-new');
  });

  // Без этого маршрута пятая просьба пикера (раскладка) получала бы 404, и
  // человек видел бы «менеджер не отвечает» — неотличимо от лежащей службы.
  it('раскладка claude-wt ведёт в claude-place, а не в place окон', () => {
    expect(routeToCommand('/claude-wt/place')).toBe('claude-place');
    expect(routeToCommand('/claude-wt/terminal')).toBe('claude-terminal');
  });

  it('тип проекта из ^K пикера — claude-project-type', () => {
    expect(routeToCommand('/claude-wt/project-type')).toBe('claude-project-type');
  });

  it('явная иконка и значок окна сессии из claude-wt CLI', () => {
    expect(routeToCommand('/claude-wt/window-icon')).toBe('claude-window-icon');
    expect(routeToCommand('/claude-wt/window-badge')).toBe('claude-window-badge');
    expect(routeToCommand('/claude-wt/window-icons')).toBe('claude-window-icons');
  });

  it('прятание кнопок панели задач', () => {
    expect(routeToCommand('/claude-wt/taskbar-hide')).toBe('claude-taskbar-hide');
    expect(routeToCommand('/claude-wt/window-taskbar')).toBe('claude-window-taskbar');
    expect(routeToCommand('/claude-wt/taskbar-show-all')).toBe('claude-taskbar-show-all');
    expect(routeToCommand('/claude-wt/taskbar-release')).toBe('claude-taskbar-release');
  });

  it('чужой путь — null', () => {
    expect(routeToCommand('/nope')).toBe(null);
    expect(routeToCommand('/')).toBe(null);
  });

  it('routes bell-mail through the command map', () => {
    expect(routeToCommand('/claude-wt/bell-mail')).toBe('claude-bell-mail');
  });
});

describe('startHttpServer', () => {
  // EADDRINUSE раньше уходил в неперехваченное исключение и ронял весь
  // служебный процесс — mqtt-клиент, HA-экспорт, статистику, автопостановщик
  // и сторож демона заодно с http-транспортом. Красит эту находку правка
  // src/http-server.js: подписка на 'error' у server.
  it('занятый порт не роняет процесс — пишет строку в лог и не бросает', async () => {
    const blocker = net.createServer();
    await new Promise((resolve) => blocker.listen(0, resolve));
    const port = blocker.address().port;

    const logged = [];
    let onError;
    const errored = new Promise((resolve) => { onError = resolve; });
    const log = (msg, level) => {
      logged.push({ msg, level });
      if (level === 'error') onError();
    };

    expect(() => startHttpServer({ router: { dispatch: async () => ({ ok: true }) }, port, log }))
      .not.toThrow();
    await errored;

    expect(logged.some((l) => l.level === 'error')).toBe(true);
    blocker.close();
  });

  // Дребезг платы (claude-place/claude-snapshot-restore, throttlePress) даёт
  // роутеру result: DROPPED. По MQTT это была просто тишина; по http `200
  // {"ok":true}` был бы подтверждённым успехом несделанного действия.
  it('отброшенное ограничителем нажатие отвечает 429, а не 200', async () => {
    const router = { dispatch: async () => ({ ok: true, result: DROPPED }) };
    const server = startHttpServer({ router, port: 0, log: () => {} });
    await new Promise((resolve) => server.once('listening', resolve));
    const port = server.address().port;

    const res = await fetch(`http://127.0.0.1:${port}/claude-wt/place`, { method: 'POST', body: '{}' });
    expect(res.status).toBe(429);
    // Код прежний — пикер показывает его в статуслайне; тело по контракту
    // отказов ({ok:false, reason}) — его читает CLI claude-wt, `error` — пикер.
    expect(await res.json()).toEqual({ ok: false, reason: 'throttled', error: 'throttled' });

    server.close();
  });

  it('POST /claude-wt/project-type доходит до команды, отказ — 200 с {ok:false, reason}', async () => {
    let got;
    const router = { dispatch: async (command, body) => { got = { command, body }; return { ok: true, result: { ok: false, reason: 'type untyped is reserved' } }; } };
    const server = startHttpServer({ router, port: 0, log: () => {} });
    await new Promise((resolve) => server.once('listening', resolve));
    const port = server.address().port;

    const res = await fetch(`http://127.0.0.1:${port}/claude-wt/project-type`, {
      method: 'POST', body: JSON.stringify({ cwd: '/p/a', type: 'untyped' }),
    });
    expect(got).toEqual({ command: 'claude-project-type', body: { cwd: '/p/a', type: 'untyped' } });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: false, reason: 'type untyped is reserved' });
    server.close();
  });

  it('промпт terminal-prompt в журнал не пишется целиком, а роутеру доходит целиком', async () => {
    const prompt = `секрет ${'ж'.repeat(3000)}`;
    let got;
    const router = { dispatch: async (_c, body) => { got = body; return { ok: true, result: { action: 'spawn' } }; } };
    const logged = [];
    const server = startHttpServer({ router, port: 0, log: (msg) => logged.push(msg) });
    await new Promise((resolve) => server.once('listening', resolve));
    const port = server.address().port;

    await fetch(`http://127.0.0.1:${port}/claude-wt/session-open`, {
      method: 'POST', body: JSON.stringify({ action: 'terminal-prompt', cwd: '/p/site', prompt }),
    });
    expect(got.prompt).toBe(prompt);
    const line = logged.find(l => l.includes('terminal-prompt'));
    expect(line).toContain('секрет');
    expect(line).not.toContain('ж'.repeat(200));

    server.close();
  });

  const fakeDock = { count: 5, svg: (n) => (n <= 5 ? `<svg data-slot="${n}"></svg>` : null) };

  async function listen(opts) {
    const server = startHttpServer({ port: 0, log: () => {}, ...opts });
    await new Promise((resolve) => server.once('listening', resolve));
    return { server, port: server.address().port };
  }

  it('passes a live disconnect check to a queued bell-mail command', async () => {
    let release;
    const wait = new Promise(resolve => { release = resolve; });
    const dispatch = vi.fn(async () => { await wait; return { ok: true }; });
    const { server, port } = await listen({ router: { dispatch } });
    const req = http.request({ host: '127.0.0.1', port, method: 'POST', path: '/claude-wt/bell-mail' });
    req.on('error', () => {}); // Intentional client abort.
    try {
      req.end(JSON.stringify({ operation: 'activateV2' }));
      await vi.waitFor(() => expect(dispatch).toHaveBeenCalledTimes(1));
      const [, , context] = dispatch.mock.calls[0];
      expect(context.disconnected()).toBe(false);
      req.destroy();
      await vi.waitFor(() => expect(context.disconnected()).toBe(true));
    } finally {
      release();
      req.destroy();
      server.close();
    }
  });

  it('accepts bell-mail bodies below 8 KiB and rejects oversized bodies before dispatch', async () => {
    const dispatch = vi.fn(async () => ({ ok: true }));
    const { server, port } = await listen({ router: { dispatch } });
    try {
      const target = `http://127.0.0.1:${port}/claude-wt/bell-mail`;
      const post = size => fetch(target, { method: 'POST', body: JSON.stringify({ padding: 'x'.repeat(size) }) });
      const accepted = await post(8000);
      expect(accepted.status).toBe(200);
      await accepted.json();
      dispatch.mockClear();
      const response = await post(8192);
      expect(response.status).toBe(413);
      await response.json();
      expect(dispatch).not.toHaveBeenCalled();
    } finally {
      server.close();
    }
  });

  it('/claude-wt/terminal: 200 с терминалом, а у старого конфига — голый ok', async () => {
    // Контракт ccfzf-picker: name/command/args между исполняемым и хвостом;
    // без command пикер берёт свой пресет.
    let answer = { name: 'wezterm', command: 'wezterm-gui.exe', args: ['start', '--'] };
    const router = { dispatch: async (cmd) => (cmd === 'claude-terminal' ? { ok: true, result: answer } : { ok: false, error: cmd }) };
    const { server, port } = await listen({ router });
    const url = `http://127.0.0.1:${port}/claude-wt/terminal`;

    let res = await fetch(url, { method: 'POST', body: '{}' });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, name: 'wezterm', command: 'wezterm-gui.exe', args: ['start', '--'] });

    answer = {};
    res = await fetch(url, { method: 'POST', body: '{}' });
    expect(await res.json()).toEqual({ ok: true });

    server.close();
  });

  it('картинка слота отдаётся по GET как SVG и не кэшируется', async () => {
    // Плагин перечитывает картинку своим таймером; закэшированная кнопка
    // застыла бы на состоянии получасовой давности.
    const { server, port } = await listen({ router: { dispatch: async () => ({ ok: true }) }, dock: fakeDock });

    const res = await fetch(`http://127.0.0.1:${port}/claude-wt/slot/3.svg`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('image/svg+xml');
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(await res.text()).toContain('data-slot="3"');

    server.close();
  });

  it('номер вне диапазона — 404, а не пустая картинка', async () => {
    // Это опечатка в настройке кнопки, и она должна быть видна.
    const { server, port } = await listen({ router: { dispatch: async () => ({ ok: true }) }, dock: fakeDock });
    expect((await fetch(`http://127.0.0.1:${port}/claude-wt/slot/9.svg`)).status).toBe(404);
    expect((await fetch(`http://127.0.0.1:${port}/claude-wt/slot/9/press`, { method: 'POST' })).status).toBe(404);
    server.close();
  });

  it('нажатие доезжает до команды с номером слота из пути', async () => {
    const seen = [];
    const router = { dispatch: async (command, body) => { seen.push([command, body]); return { ok: true, result: { id: 'x' } }; } };
    const { server, port } = await listen({ router, dock: fakeDock });

    const res = await fetch(`http://127.0.0.1:${port}/claude-wt/slot/2/press`, { method: 'POST' });

    expect(res.status).toBe(200);
    expect(seen).toEqual([['claude-dock-press', { slot: 2 }]]);
    server.close();
  });

  it('версия из ?v= доезжает до команды, а 409 — до клиента', async () => {
    const seen = [];
    const router = {
      dispatch: async (command, body) => {
        seen.push([command, body]);
        return { ok: true, result: { httpStatus: 409, error: 'unknown version' } };
      },
    };
    const { server, port } = await listen({ router, dock: fakeDock });
    const press = (q) => fetch(`http://127.0.0.1:${port}/claude-wt/slot/2/press${q}`, { method: 'POST' });

    expect((await press('?v=abc')).status).toBe(409);
    // Пустая версия — всё равно версия: по последнему снимку её резолвить нельзя.
    await press('?v=');
    expect(seen).toEqual([
      ['claude-dock-press', { slot: 2, v: 'abc' }],
      ['claude-dock-press', { slot: 2, v: '' }],
    ]);
    server.close();
  });

  it('/claude-wt/slots: выдача с ETag, та же версия — 304 без тела', async () => {
    const slots = [{ slot: 1, svg: '<svg/>' }];
    let version = 'v1';
    const dock = { count: 1, svg: () => '<svg/>', frame: () => ({ version, slots }) };
    const { server, port } = await listen({ router: { dispatch: async () => ({ ok: true }) }, dock });
    const get = (tag) => fetch(`http://127.0.0.1:${port}/claude-wt/slots`, { headers: tag ? { 'If-None-Match': tag } : {} });

    const first = await get();
    expect(first.status).toBe(200);
    expect(first.headers.get('etag')).toBe('"v1"');
    expect(first.headers.get('cache-control')).toBe('no-store');
    expect(await first.json()).toEqual({ version: 'v1', count: 1, slots });

    for (const tag of ['"v1"', 'W/"v1"', '"old", "v1"']) {
      const same = await get(tag);
      expect(same.status).toBe(304);
      expect(same.headers.get('etag')).toBe('"v1"');
      expect(same.headers.get('cache-control')).toBe('no-store');
      expect(await same.text()).toBe('');
    }

    version = 'v2';
    expect((await get('"v1"')).status).toBe(200);
    server.close();
  });

  it('/claude-wt/slots без доски — 404', async () => {
    const { server, port } = await listen({ router: { dispatch: async () => ({ ok: true }) } });
    expect((await fetch(`http://127.0.0.1:${port}/claude-wt/slots`)).status).toBe(404);
    server.close();
  });

  it('без доски обоих путей нет вовсе', async () => {
    const { server, port } = await listen({ router: { dispatch: async () => ({ ok: true }) } });
    expect((await fetch(`http://127.0.0.1:${port}/claude-wt/slot/1.svg`)).status).toBe(404);
    expect((await fetch(`http://127.0.0.1:${port}/claude-wt/slot/1/press`, { method: 'POST' })).status).toBe(404);
    server.close();
  });

  it('командные пути по GET по-прежнему 405', async () => {
    // Ветка GET заведена ради картинок; открыть по ней роутер команд значило бы
    // отдать перезагрузку и раскладку окон любому, кто откроет ссылку.
    const { server, port } = await listen({ router: { dispatch: async () => ({ ok: true }) }, dock: fakeDock });
    expect((await fetch(`http://127.0.0.1:${port}/claude-wt/focus`)).status).toBe(405);
    server.close();
  });

  // Отказ, у которого есть свой код (400/403 у session-new), отдаётся этим
  // кодом: голове надо отличить «каталог не в списке» от «служба упала».
  it('httpStatus из результата команды становится кодом ответа', async () => {
    const router = { dispatch: async () => ({ ok: true, result: { httpStatus: 403, error: 'cwd /etc is not in claudeWt.projects' } }) };
    const { server, port } = await listen({ router });
    const res = await fetch(`http://127.0.0.1:${port}/claude-wt/session-new`, { method: 'POST', body: '{}' });
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'cwd /etc is not in claudeWt.projects' });
    server.close();
  });

  it('удачный session-new отдаёт id и имя в теле', async () => {
    const result = { action: 'spawn', sessionId: 'u-1', name: 'task-a' };
    const router = { dispatch: async () => ({ ok: true, result }) };
    const { server, port } = await listen({ router });
    const res = await fetch(`http://127.0.0.1:${port}/claude-wt/session-new`, { method: 'POST', body: '{}' });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, ...result });
    server.close();
  });
});

describe('isLocalRequest', () => {
  it.each(['127.0.0.1', '::1', '::ffff:127.0.0.1'])('адрес %s с местным Host — да', (remoteAddress) => {
    for (const host of ['127.0.0.1:9722', 'localhost:9722', 'localhost', '127.0.0.1', 'LOCALHOST:9722']) {
      expect(isLocalRequest({ remoteAddress, host })).toBe(true);
    }
  });

  it.each(['192.168.1.5', '::ffff:192.168.1.5', '0.0.0.0', '', undefined])('адрес %s — нет', (remoteAddress) => {
    expect(isLocalRequest({ remoteAddress, host: '127.0.0.1:9722' })).toBe(false);
  });

  it.each([
    'evil.test', '127.0.0.1.evil.test:9722', 'localhost.evil.test', 'evil.test:9722', 'localhost:9722@evil.test',
    'x127.0.0.1', '127x0x0x1', 'localhost:', '', undefined,
  ])('Host %s — нет', (host) => {
    // Подмена DNS: страница evil.test ведёт на 127.0.0.1, но Host у неё свой.
    expect(isLocalRequest({ remoteAddress: '127.0.0.1', host })).toBe(false);
  });
});

describe('кнопки ответов', () => {
  const FRAME = { version: 'v1', keys: [{ key: 1, svg: '<svg/>' }] };
  let answers;
  let dispatch;
  let logged;
  let servers;

  beforeEach(() => {
    answers = {
      count: 4,
      frame: vi.fn(() => FRAME),
      press: vi.fn(async () => ({ status: 200, body: FRAME })),
      result: vi.fn(async () => ({ status: 200, body: { result: 'sent' } })),
      more: vi.fn(() => ({ status: 200, body: { ...FRAME, mode: 'menu' } })),
    };
    dispatch = vi.fn(async () => ({ ok: true }));
    logged = [];
    servers = [];
  });
  afterEach(() => servers.forEach((server) => server.close()));

  async function listen(opts = {}) {
    const server = startHttpServer({ router: { dispatch }, port: 0, log: (msg) => logged.push(msg), answers, ...opts });
    servers.push(server);
    await new Promise((resolve) => server.once('listening', resolve));
    return { server, base: `http://127.0.0.1:${server.address().port}/claude-wt/answers` };
  }

  it('POST /more без запроса — переключить меню; со slot и v — меню слота', async () => {
    const { base } = await listen();
    let res = await fetch(`${base}/more`, { method: 'POST' });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ...FRAME, mode: 'menu' });
    await fetch(`${base}/more?slot=3&v=abc`, { method: 'POST' });
    expect(answers.more.mock.calls).toEqual([[{ slot: undefined, version: undefined }], [{ slot: 3, version: 'abc' }]]);
    answers.more.mockReturnValueOnce({ status: 409, body: FRAME });
    res = await fetch(`${base}/more?slot=3&v=old`, { method: 'POST' });
    expect(res.status).toBe(409);
  });

  it('POST /more с кривым slot — 400; GET /more — не наш путь', async () => {
    const { base } = await listen();
    for (const q of ['?slot=x', '?slot=0', '?slot=1.5', '?slot=']) {
      expect((await fetch(`${base}/more${q}`, { method: 'POST' })).status).toBe(400);
    }
    expect(answers.more).not.toHaveBeenCalled();
    expect((await fetch(`${base}/more`)).status).not.toBe(200);
  });

  /** Запрос со своим Host: fetch его подменяет. */
  const withHost = (base, method, path, host) => new Promise((resolve, reject) => {
    const req = http.request(`${base}${path}`, { method, headers: { Host: host } }, (res) => {
      res.resume();
      res.on('end', () => resolve(res.statusCode));
    });
    req.on('error', reject);
    req.end();
  });

  /** Запрос с чужого адреса: обработчик получает поддельные req и res. */
  const fromAddress = (server, method, url, remoteAddress) => new Promise((resolve) => {
    const res = { writeHead(status) { this.status = status; }, end() { resolve(this.status); } };
    server.emit('request', { method, url, headers: { host: '127.0.0.1:9722' }, socket: { remoteAddress } }, res);
  });

  const PATHS = [
    ['GET', ''], ['GET', '/'], ['GET', '?x=1'], ['GET', '/?x=1'],
    ['POST', '/1/press?v=v1'], ['POST', '/1/press/?v=v1'], ['POST', '/9/press'], ['POST', ''],
    ['GET', '/result?v=v1'], ['GET', '/result/?v=v1'],
  ];

  it('GET: 200 с версией и картинками, та же версия — 304', async () => {
    const { base } = await listen();
    const first = await fetch(base);
    expect(first.status).toBe(200);
    expect(first.headers.get('etag')).toBe('"v1"');
    expect(first.headers.get('cache-control')).toBe('no-store');
    expect(first.headers.get('content-type')).toContain('application/json');
    expect(await first.json()).toEqual(FRAME);

    const same = await fetch(base, { headers: { 'If-None-Match': '"v1"' } });
    expect(same.status).toBe(304);
    expect(same.headers.get('etag')).toBe('"v1"');
    expect(same.headers.get('cache-control')).toBe('no-store');
    expect((await fetch(base, { headers: { 'If-None-Match': '"v0"' } })).status).toBe(200);
  });

  it.each(PATHS)('%s %s с чужим Host — 403, ничего не вызвано', async (method, path) => {
    const { base } = await listen();
    for (const host of ['evil.test', '127.0.0.1.evil.test:9722']) {
      expect(await withHost(base, method, path, host)).toBe(403);
    }
    expect(answers.frame).not.toHaveBeenCalled();
    expect(answers.press).not.toHaveBeenCalled();
    expect(answers.result).not.toHaveBeenCalled();
    expect(dispatch).not.toHaveBeenCalled();
  });

  it.each(PATHS)('%s %s с чужого адреса — 403, ничего не вызвано', async (method, path) => {
    const { server } = await listen();
    expect(await fromAddress(server, method, `/claude-wt/answers${path}`, '192.168.1.5')).toBe(403);
    expect(answers.frame).not.toHaveBeenCalled();
    expect(answers.press).not.toHaveBeenCalled();
    expect(answers.result).not.toHaveBeenCalled();
    expect(dispatch).not.toHaveBeenCalled();
  });

  it('остальные пути с чужого адреса и с чужим Host работают как раньше', async () => {
    // Их зовут пикер и CLI с других машин.
    const { server, base } = await listen();
    expect(await fromAddress(server, 'GET', '/claude-wt/slots', '192.168.1.5')).toBe(404);
    expect(await withHost(base.replace('/answers', '/terminal'), 'POST', '', 'manager.test')).toBe(200);
    expect(dispatch).toHaveBeenCalledOnce();
  });

  it.each([200, 409])('POST: %s из press() доходит с телом', async (status) => {
    // Кадр другой версии: видно, что тело из press(), а не из frame().
    const body = { ...FRAME, version: 'v2' };
    answers.press.mockResolvedValue({ status, body });
    const { base } = await listen();
    // Тело не читается: кривой JSON не мешает нажатию.
    const res = await fetch(`${base}/2/press?v=v1`, { method: 'POST', body: '{криво' });
    expect(res.status).toBe(status);
    expect(await res.json()).toEqual(body);
    expect(answers.press).toHaveBeenCalledExactlyOnceWith(2, 'v1', { hold: false });
    expect(dispatch).not.toHaveBeenCalled();
  });

  it.each([
    [200, { result: 'sent' }],
    [200, { result: 'refused', reason: 'придуманная причина' }],
    [404, { error: 'Unknown press' }],
  ])('GET result отдаёт статус %s и тело из result(): %j', async (status, body) => {
    answers.result.mockResolvedValue({ status, body });
    const { base } = await listen();
    const res = await fetch(`${base}/result?v=v1`);
    expect(res.status).toBe(status);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.get('content-type')).toContain('application/json');
    expect(await res.json()).toEqual(body);
    expect(answers.result).toHaveBeenCalledExactlyOnceWith('v1');
    // Результат нажатия не читает кнопки и ничего не печатает.
    expect(answers.frame).not.toHaveBeenCalled();
    expect(answers.press).not.toHaveBeenCalled();
    expect(dispatch).not.toHaveBeenCalled();
  });

  it('GET result: косая черта в конце не мешает, без v приходит undefined', async () => {
    const { base } = await listen();
    expect((await fetch(`${base}/result/?v=v2`)).status).toBe(200);
    expect((await fetch(`${base}/result`)).status).toBe(200);
    expect(answers.result.mock.calls).toEqual([['v2'], [undefined]]);
  });

  it('POST result — 404, result не вызван', async () => {
    const { base } = await listen();
    expect((await fetch(`${base}/result?v=v1`, { method: 'POST' })).status).toBe(404);
    expect(answers.result).not.toHaveBeenCalled();
  });

  it('пока результат ждут, другие запросы работают', async () => {
    let finish;
    answers.result.mockReturnValue(new Promise((resolve) => { finish = resolve; }));
    const { base } = await listen();
    const waiting = fetch(`${base}/result?v=v1`);
    await vi.waitFor(() => expect(answers.result).toHaveBeenCalledOnce());
    expect((await fetch(base)).status).toBe(200);
    finish({ status: 200, body: { result: 'sent' } });
    const res = await waiting;
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ result: 'sent' });
  });

  it('клиент ушёл, не дождавшись результата: ошибок нет, служба работает дальше', async () => {
    let finish;
    answers.result.mockReturnValue(new Promise((resolve) => { finish = resolve; }));
    const { server, base } = await listen();
    // Служба должна заметить обрыв до того, как результат станет известен:
    // ответ на стороне сервера закрывается, когда рвётся его соединение.
    // (getConnections на Node 20 после обрыва ещё считает соединение.)
    const responseClosed = new Promise((resolve) => {
      server.once('request', (req, res) => res.once('close', resolve));
    });
    const abort = new AbortController();
    const waiting = fetch(`${base}/result?v=v1`, { signal: abort.signal });
    await vi.waitFor(() => expect(answers.result).toHaveBeenCalledOnce());
    abort.abort();
    await expect(waiting).rejects.toThrow();
    await responseClosed;
    finish({ status: 200, body: { result: 'sent' } });
    // Ответ пишется после микрозадач, ошибка записи пришла бы через nextTick:
    // два оборота цикла событий покрывают и то и другое.
    await new Promise((resolve) => setImmediate(resolve));
    await new Promise((resolve) => setImmediate(resolve));
    // В журнале только строка запуска: ни ошибки записи, ни отказа.
    expect(logged.filter((line) => !line.includes('listening'))).toEqual([]);
    expect((await fetch(base)).status).toBe(200);
  });

  it('клавиша 0 или 5 — 404; без v приходит undefined, пустая v — пустая строка', async () => {
    const { base } = await listen();
    const post = (path) => fetch(`${base}${path}`, { method: 'POST' });
    expect((await post('/0/press?v=v1')).status).toBe(404);
    expect((await post('/5/press?v=v1')).status).toBe(404);
    expect((await post('/x/press?v=v1')).status).toBe(404);
    expect(answers.press).not.toHaveBeenCalled();
    await post('/4/press');
    await post('/1/press?v=');
    await post('/2/press?v=v2&hold=1');
    await post('/3/press?v=v3&hold=yes');
    expect(answers.press.mock.calls).toEqual([
      [4, undefined, { hold: false }], [1, '', { hold: false }], [2, 'v2', { hold: true }], [3, 'v3', { hold: false }],
    ]);
    expect(dispatch).not.toHaveBeenCalled();
  });

  it('нажать через GET нельзя — 405', async () => {
    const { base } = await listen();
    expect((await fetch(`${base}/1/press?v=v1`)).status).toBe(405);
    expect(answers.press).not.toHaveBeenCalled();
  });

  it('исключение в result() — 500 без текста исключения, он только в логе', async () => {
    answers.result.mockRejectedValueOnce(new Error('сбой result sess-demo'));
    const { base } = await listen();
    const res = await fetch(`${base}/result?v=v1`);
    expect(res.status).toBe(500);
    expect(await res.text()).not.toContain('sess-demo');
    expect(logged.some((l) => l.includes('сбой result'))).toBe(true);
    expect((await fetch(base)).status).toBe(200);
  });

  it('исключение в frame() или press() — 500, служба работает дальше', async () => {
    const { base } = await listen();
    answers.frame.mockImplementationOnce(() => { throw new Error('сбой frame sess-demo'); });
    const get = await fetch(base);
    expect(get.status).toBe(500);
    expect(await get.text()).not.toContain('sess-demo');
    answers.press.mockRejectedValueOnce(new Error('сбой press sess-demo'));
    const post = await fetch(`${base}/1/press?v=v1`, { method: 'POST' });
    expect(post.status).toBe(500);
    expect(await post.text()).not.toContain('sess-demo');
    expect(logged.some((l) => l.includes('сбой frame'))).toBe(true);
    expect(logged.some((l) => l.includes('сбой press'))).toBe(true);
    expect((await fetch(base)).status).toBe(200);
  });

  it('answers: null — как неизвестные пути: GET 405, POST 404', async () => {
    const { server, base } = await listen({ answers: null });
    expect((await fetch(base)).status).toBe(405);
    expect((await fetch(`${base}/result?v=v1`)).status).toBe(405);
    expect((await fetch(`${base}/1/press?v=v1`, { method: 'POST' })).status).toBe(404);
    expect(await fromAddress(server, 'GET', '/claude-wt/answers', '192.168.1.5')).toBe(405);
    expect(dispatch).not.toHaveBeenCalled();
  });
});

describe('ответы пикера: /claude-wt/session-answers', () => {
  const FRAME = { version: 'v1', id: 's1', name: 'alpha', state: 'review', at: 1, kind: 'none', reason: 'нет вопросов', waiting: [] };
  const PICKS = { id: 's1', version: 'v1', picks: [{ n: 1, letter: 'a' }] };
  let sessionAnswers;
  let dispatch;
  let servers;

  beforeEach(() => {
    sessionAnswers = {
      frame: vi.fn(async () => FRAME),
      press: vi.fn(async () => ({ status: 200, body: { result: 'sent', frame: FRAME } })),
      waiting: vi.fn(() => [{ id: 's1', name: 'alpha' }]),
    };
    dispatch = vi.fn(async () => ({ ok: true }));
    servers = [];
  });
  afterEach(() => servers.forEach((server) => server.close()));

  // Без доски: блока `streamdock` нет, answers и dock — null.
  async function listen() {
    const server = startHttpServer({ router: { dispatch }, port: 0, log: () => {}, sessionAnswers });
    servers.push(server);
    await new Promise((resolve) => server.once('listening', resolve));
    return { server, base: `http://127.0.0.1:${server.address().port}/claude-wt/session-answers` };
  }

  const post = (url, body) => fetch(url, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: typeof body === 'string' ? body : JSON.stringify(body),
  });

  it('GET без id — кадр самой давней, с id — этой сессии; без доски маршруты отвечают', async () => {
    const { base } = await listen();
    let res = await fetch(base);
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(await res.json()).toEqual(FRAME);
    res = await fetch(`${base}?id=s1`);
    expect(res.status).toBe(200);
    const off = { includeSeen: false };
    expect(sessionAnswers.frame.mock.calls).toEqual([[undefined, off], ['s1', off]]);
  });

  it('GET /waiting — только список, кадр не строится; список не прочитан — 500', async () => {
    const { base } = await listen();
    let res = await fetch(`${base}/waiting`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ waiting: [{ id: 's1', name: 'alpha' }] });
    expect(sessionAnswers.frame).not.toHaveBeenCalled();
    sessionAnswers.waiting.mockImplementationOnce(() => { throw new Error('boom'); });
    res = await fetch(`${base}/waiting`);
    expect(res.status).toBe(500);
    expect((await res.json()).waiting).toBeUndefined();
  });

  it('GET includeSeen=1 включает флаг, другие значения — нет', async () => {
    const { base } = await listen();
    for (const query of ['?includeSeen=1', '?id=s1&includeSeen=1', '?includeSeen=true', '?includeSeen=0', '?includeSeen']) {
      await fetch(`${base}${query}`);
    }
    expect(sessionAnswers.frame.mock.calls.map(([id, opts]) => [id, opts.includeSeen])).toEqual([
      [undefined, true], ['s1', true], [undefined, false], [undefined, false], [undefined, false],
    ]);
  });

  it('GET hwnd доходит до модуля только целым положительным числом', async () => {
    const { base } = await listen();
    for (const query of ['?hwnd=222&includeSeen=1', '?hwnd=abc', '?hwnd=-1', '?hwnd=0', '?hwnd=1.5', '?hwnd=']) {
      expect((await fetch(`${base}${query}`)).status).toBe(200);
    }
    expect(sessionAnswers.frame.mock.calls.map(([, opts]) => opts.hwnd)).toEqual([
      222, undefined, undefined, undefined, undefined, undefined,
    ]);
    expect(sessionAnswers.frame.mock.calls[0]).toEqual([undefined, { includeSeen: true, hwnd: 222 }]);
  });

  it('GET entry доходит до модуля', async () => {
    const { base } = await listen();
    await fetch(`${base}?id=s1&entry=9f`);
    await fetch(`${base}?id=s1&entry=`);
    expect(sessionAnswers.frame.mock.calls.map(([, opts]) => opts.entry)).toEqual(['9f', undefined]);
  });

  it('POST /press — includeSeen из тела доходит до модуля', async () => {
    const { base } = await listen();
    await post(`${base}/press`, { ...PICKS, includeSeen: true });
    expect(sessionAnswers.press).toHaveBeenCalledWith({ ...PICKS, includeSeen: true });
  });

  it('POST /press — тело уходит модулю, его код и тело — как есть (200, 409, 400)', async () => {
    const { base } = await listen();
    let res = await post(`${base}/press`, PICKS);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ result: 'sent', frame: FRAME });
    expect(sessionAnswers.press).toHaveBeenCalledWith(PICKS);
    sessionAnswers.press.mockResolvedValueOnce({ status: 409, body: { error: 'stale', frame: FRAME } });
    res = await post(`${base}/press`, PICKS);
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: 'stale', frame: FRAME });
    // У диалога два пункта — модуль знает вид кадра и отвечает 400.
    sessionAnswers.press.mockResolvedValueOnce({ status: 400, body: { error: 'у диалога нужен ровно один {option}' } });
    res = await post(`${base}/press`, { id: 's1', version: 'v1', picks: [{ option: 1 }, { option: 2 }] });
    expect(res.status).toBe(400);
  });

  it('POST /press — notes на 8000 символов (кириллица, \\uXXXX) доходит до модуля, больше 64 КБ — 413', async () => {
    const { base } = await listen();
    const notes = 'я'.repeat(8000);
    const ascii = JSON.stringify({ ...PICKS, notes }).replace(/[\u0080-\uffff]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
    let res = await post(`${base}/press`, ascii);
    expect(res.status).toBe(200);
    expect(sessionAnswers.press).toHaveBeenCalledWith({ ...PICKS, notes });
    res = await post(`${base}/press`, { ...PICKS, notes: 'x'.repeat(70 * 1024) });
    expect(res.status).toBe(413);
  });

  it('POST /press не-JSON — 400, модуль не вызван (вид тела проверяет press)', async () => {
    const { base } = await listen();
    const res = await post(`${base}/press`, '{не json');
    expect(res.status).toBe(400);
    expect((await res.json()).error).toEqual(expect.any(String));
    expect(sessionAnswers.press).not.toHaveBeenCalled();
  });

  /** Запрос со своим Host: fetch его подменяет. */
  const withHost = (url, method, host) => new Promise((resolve, reject) => {
    const req = http.request(url, { method, headers: { Host: host } }, (res) => {
      res.resume();
      res.on('end', () => resolve(res.statusCode));
    });
    req.on('error', reject);
    req.end();
  });
  const fromAddress = (server, method, url, remoteAddress) => new Promise((resolve) => {
    const res = { writeHead(status) { this.status = status; }, end() { resolve(this.status); } };
    server.emit('request', { method, url, headers: { host: '127.0.0.1:9722' }, socket: { remoteAddress } }, res);
  });

  it.each([['GET', ''], ['GET', '?id=s1'], ['POST', '/press'], ['GET', '/waiting'], ['GET', '/x']])('%s %s не с loopback или с чужим Host — 403, модуль не вызван', async (method, path) => {
    const { server, base } = await listen();
    expect(await withHost(`${base}${path}`, method, 'evil.test')).toBe(403);
    expect(await fromAddress(server, method, `/claude-wt/session-answers${path}`, '192.168.1.5')).toBe(403);
    expect(sessionAnswers.frame).not.toHaveBeenCalled();
    expect(sessionAnswers.press).not.toHaveBeenCalled();
    expect(sessionAnswers.waiting).not.toHaveBeenCalled();
    expect(dispatch).not.toHaveBeenCalled();
  });

  it('чужой путь под префиксом и GET /press — 404', async () => {
    const { base } = await listen();
    expect((await fetch(`${base}/x`)).status).toBe(404);
    expect((await fetch(`${base}/press`)).status).toBe(404);
  });

  it('модуль упал — 500', async () => {
    sessionAnswers.frame.mockRejectedValueOnce(new Error('boom'));
    const { base } = await listen();
    expect((await fetch(base)).status).toBe(500);
  });
});

describe('пауза входящих: /inbox/*', () => {
  const COMMANDS = { pause: 'inbox-pause', resume: 'inbox-resume', status: 'inbox-status' };
  let dispatch;
  let servers;

  beforeEach(() => {
    dispatch = vi.fn(async () => ({ ok: true, result: { paused: false, until: null } }));
    servers = [];
  });
  afterEach(() => servers.forEach((server) => server.close()));

  async function listen() {
    const server = startHttpServer({ router: { dispatch }, port: 0, log: () => {} });
    servers.push(server);
    await new Promise((resolve) => server.once('listening', resolve));
    return { server, base: `http://127.0.0.1:${server.address().port}` };
  }

  const withHost = (base, path, host) => new Promise((resolve, reject) => {
    const req = http.request(`${base}${path}`, { method: 'POST', headers: { Host: host } }, (res) => {
      let text = '';
      res.on('data', (chunk) => { text += chunk; });
      res.on('end', () => resolve({ status: res.statusCode, text }));
    });
    req.on('error', reject);
    req.end('{"minutes":5}');
  });

  const fromAddress = (server, url, remoteAddress) => new Promise((resolve) => {
    const res = {
      writeHead(status) { this.status = status; },
      end(text) { resolve({ status: this.status, text }); },
    };
    server.emit('request', { method: 'POST', url, headers: { host: '127.0.0.1:9722' }, socket: { remoteAddress } }, res);
  });

  it('пути ведут в команды', () => {
    for (const [name, command] of Object.entries(COMMANDS)) {
      expect(routeToCommand(`/inbox/${name}`)).toBe(command);
      expect(routeToCommand(`/inbox/${name}/`)).toBe(command);
    }
  });

  it.each(Object.keys(COMMANDS))('POST /inbox/%s с этой машины доходит до роутера с телом', async (name) => {
    const { base } = await listen();
    const res = await fetch(`${base}/inbox/${name}`, { method: 'POST', body: '{"minutes":30}' });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, paused: false, until: null });
    expect(dispatch).toHaveBeenCalledWith(COMMANDS[name], { minutes: 30 });
  });

  it.each(Object.keys(COMMANDS))('POST /inbox/%s с чужим Host — 403, роутер не вызван', async (name) => {
    const { base } = await listen();
    for (const host of ['evil.test', '127.0.0.1.evil.test:9722']) {
      const res = await withHost(base, `/inbox/${name}`, host);
      expect(res.status).toBe(403);
      expect(JSON.parse(res.text)).toEqual({ error: 'Forbidden' });
    }
    expect(dispatch).not.toHaveBeenCalled();
  });

  it.each(Object.keys(COMMANDS))('POST /inbox/%s с чужого адреса — 403, роутер не вызван', async (name) => {
    const { server } = await listen();
    const res = await fromAddress(server, `/inbox/${name}`, '192.168.1.5');
    expect(res.status).toBe(403);
    expect(JSON.parse(res.text)).toEqual({ error: 'Forbidden' });
    expect(dispatch).not.toHaveBeenCalled();
  });

  it('keeps the existing HTTP access for taskbar-release', async () => {
    const { base } = await listen();
    const route = '/claude-wt/taskbar-release';
    expect((await withHost(base, route, 'manager.example.test')).status).toBe(200);
    expect(dispatch).toHaveBeenCalledWith('claude-taskbar-release', { minutes: 5 });
  });

  it('чужому запросу отказ приходит до разбора тела', async () => {
    const { base } = await listen();
    const res = await new Promise((resolve, reject) => {
      const req = http.request(`${base}/inbox/pause`, { method: 'POST', headers: { Host: 'evil.test' } }, (r) => {
        r.resume();
        r.on('end', () => resolve(r.statusCode));
      });
      req.on('error', reject);
      req.end('не json');
    });
    expect(res).toBe(403);
  });

  it('отказ с кодом 400 доходит до клиента с текстом ошибки', async () => {
    dispatch.mockResolvedValueOnce({ ok: true, result: { httpStatus: 400, error: 'minutes must be a positive number up to 10080' } });
    const { base } = await listen();
    const res = await fetch(`${base}/inbox/pause`, { method: 'POST', body: '{"minutes":-1}' });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'minutes must be a positive number up to 10080' });
  });
});

describe('дашборд агентов: GET /claude-wt/dashboard', () => {
  let servers;
  beforeEach(() => { servers = []; });
  afterEach(() => servers.forEach((server) => server.close()));

  const dispatch = vi.fn(async () => ({ ok: true }));
  async function listen(opts) {
    const server = startHttpServer({ router: { dispatch }, port: 0, log: () => {}, ...opts });
    servers.push(server);
    await new Promise((resolve) => server.once('listening', resolve));
    return `http://127.0.0.1:${server.address().port}/claude-wt/dashboard`;
  }
  const dashboard = { html: () => '<!DOCTYPE html><meta http-equiv="refresh" content="10">дерево' };

  it('отдаёт HTML без кэша', async () => {
    const url = await listen({ dashboard });
    const res = await fetch(url);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('text/html; charset=utf-8');
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(await res.text()).toContain('<meta http-equiv="refresh" content="10">');
  });

  it('терпит запрос и хвостовую косую черту', async () => {
    const url = await listen({ dashboard });
    expect((await fetch(`${url}?x=1`)).status).toBe(200);
    expect((await fetch(`${url}/`)).status).toBe(200);
  });

  it('без dashboard — 404, остальное как раньше', async () => {
    const url = await listen({});
    expect((await fetch(url)).status).toBe(404);
    expect((await fetch(url.replace('dashboard', 'nothing'))).status).toBe(405);
  });

  it('POST на путь — как и без дашборда', async () => {
    const withIt = await listen({ dashboard });
    const without = await listen({});
    const a = await fetch(withIt, { method: 'POST', body: '{}' });
    const b = await fetch(without, { method: 'POST', body: '{}' });
    expect(a.status).toBe(b.status);
    expect(await a.text()).toBe(await b.text());
  });

  it('html() бросил — 500 и сервер жив', async () => {
    const logged = [];
    const broken = { html: () => { throw new Error('сбой'); } };
    const url = await listen({ dashboard: broken, log: (msg) => logged.push(msg) });
    expect((await fetch(url)).status).toBe(500);
    expect(logged.some((l) => l.includes('сбой'))).toBe(true);
    expect((await fetch(url)).status).toBe(500);
  });
});

describe('кнопки ответов: долгий опрос (?wait=)', () => {
  let version;
  let hwnd;
  let answers;
  let answersWait;
  let servers;
  let logged;

  beforeEach(() => {
    version = 'v1';
    hwnd = 1;
    answers = {
      count: 5,
      frame: vi.fn(() => ({ version, keys: [{ key: 1, svg: `<svg>${version}</svg>` }] })),
      press: vi.fn(async () => ({ status: 200, body: { version, keys: [], queued: true } })),
      result: vi.fn(async () => ({ status: 200, body: { result: 'sent' } })),
      more: vi.fn(() => ({ status: 200, body: { version, keys: [] } })),
    };
    answersWait = createAnswersWait({ frame: () => answers.frame(), activeWindowId: () => hwnd });
    servers = [];
    logged = [];
  });
  afterEach(() => {
    answersWait.stop();
    servers.forEach((server) => server.close());
  });

  async function listen(opts = {}) {
    const server = startHttpServer({
      router: { dispatch: vi.fn() }, port: 0, log: (msg) => logged.push(msg), answers, answersWait, ...opts,
    });
    servers.push(server);
    await new Promise((resolve) => server.once('listening', resolve));
    return `http://127.0.0.1:${server.address().port}/claude-wt/answers`;
  }

  const same = (v = 'v1') => ({ headers: { 'If-None-Match': `"${v}"` } });

  it('без wait — как раньше: 200, затем 304 сразу; признак X-Answers-Wait на обоих', async () => {
    const base = await listen();
    const first = await fetch(base);
    expect(first.status).toBe(200);
    expect(first.headers.get('x-answers-wait')).toBe('10000');
    const again = await fetch(base, same());
    expect(again.status).toBe(304);
    expect(again.headers.get('x-answers-wait')).toBe('10000');
    expect(answersWait.size()).toBe(0);
  });

  it('служба без answersWait — признака нет, wait не держит', async () => {
    const base = await listen({ answersWait: null });
    const res = await fetch(`${base}?wait=8000`, same());
    expect(res.status).toBe(304);
    expect(res.headers.get('x-answers-wait')).toBe(null);
  });

  it('wait и та же версия — держит до смены окна, затем 200 с новым кадром', async () => {
    const base = await listen();
    const startedAt = Date.now();
    const pending = fetch(`${base}?wait=8000`, same());
    await vi.waitFor(() => expect(answersWait.size()).toBe(1));
    hwnd = 2;
    version = 'v2';
    const res = await pending;
    expect(res.status).toBe(200);
    expect(res.headers.get('etag')).toBe('"v2"');
    expect(res.headers.get('x-answers-wait')).toBe('10000');
    expect((await res.json()).version).toBe('v2');
    expect(Date.now() - startedAt).toBeLessThan(1000);
  });

  it('wait истёк — 304 с прежней версией', async () => {
    const base = await listen();
    const startedAt = Date.now();
    const res = await fetch(`${base}?wait=150`, same());
    expect(res.status).toBe(304);
    expect(res.headers.get('etag')).toBe('"v1"');
    expect(Date.now() - startedAt).toBeGreaterThanOrEqual(140);
    expect(answersWait.size()).toBe(0);
  });

  it('wait и другая версия или без If-None-Match — 200 сразу, не ждёт', async () => {
    const base = await listen();
    expect((await fetch(`${base}?wait=8000`, same('v0'))).status).toBe(200);
    expect((await fetch(`${base}?wait=8000`)).status).toBe(200);
    expect(answersWait.size()).toBe(0);
  });

  it.each(['abc', '0', '-5', ''])('wait=%s — без ожидания', async (raw) => {
    const base = await listen();
    expect((await fetch(`${base}?wait=${raw}`, same())).status).toBe(304);
    expect(answersWait.size()).toBe(0);
  });

  it('wait больше 10 с обрезается до 10 с', async () => {
    const spy = vi.spyOn(answersWait, 'wait');
    const base = await listen();
    const pending = fetch(`${base}?wait=60000`, same());
    await vi.waitFor(() => expect(spy).toHaveBeenCalledOnce());
    expect(spy).toHaveBeenCalledWith('v1', 10000);
    answersWait.stop();
    expect((await pending).status).toBe(304);
  });

  it('клиент закрыл соединение — ждущий снят', async () => {
    const base = await listen();
    const ctl = new AbortController();
    const pending = fetch(`${base}?wait=8000`, { ...same(), signal: ctl.signal }).catch((e) => e.name);
    await vi.waitFor(() => expect(answersWait.size()).toBe(1));
    ctl.abort();
    expect(await pending).toBe('AbortError');
    await vi.waitFor(() => expect(answersWait.size()).toBe(0));
    expect(logged.filter((l) => /error/i.test(l))).toEqual([]);
  });

  it('frame() бросил во время ожидания — 500 без текста, следующий запрос работает', async () => {
    const base = await listen();
    const pending = fetch(`${base}?wait=8000`, same());
    await vi.waitFor(() => expect(answersWait.size()).toBe(1));
    answers.frame.mockImplementationOnce(() => { throw new Error('сбой frame sess-demo'); });
    hwnd = 2;
    const res = await pending;
    expect(res.status).toBe(500);
    expect(await res.text()).not.toContain('sess-demo');
    expect(logged.some((l) => l.includes('сбой frame'))).toBe(true);
    expect((await fetch(base)).status).toBe(200);
  });

  it('принятое нажатие будит ждущих сразу', async () => {
    const base = await listen();
    const pending = fetch(`${base}?wait=8000`, same());
    await vi.waitFor(() => expect(answersWait.size()).toBe(1));
    answers.press.mockImplementationOnce(async () => {
      version = 'v2';
      return { status: 200, body: { version, keys: [], queued: true } };
    });
    const startedAt = Date.now();
    expect((await fetch(`${base}/1/press?v=v1`, { method: 'POST' })).status).toBe(200);
    const res = await pending;
    expect(res.status).toBe(200);
    expect(res.headers.get('etag')).toBe('"v2"');
    expect(Date.now() - startedAt).toBeLessThan(500); // меньше REBUILD_MS: разбудил poke, а не таймер
  });

  it('меню «ещё» будит ждущих сразу', async () => {
    const base = await listen();
    const pending = fetch(`${base}?wait=8000`, same());
    await vi.waitFor(() => expect(answersWait.size()).toBe(1));
    answers.more.mockImplementationOnce(() => {
      version = 'v3';
      return { status: 200, body: { version, keys: [], mode: 'menu' } };
    });
    const startedAt = Date.now();
    await fetch(`${base}/more`, { method: 'POST' });
    expect((await pending).headers.get('etag')).toBe('"v3"');
    expect(Date.now() - startedAt).toBeLessThan(500); // меньше REBUILD_MS: разбудил poke, а не таймер
  });

  it('403 чужому адресу — раньше ожидания', async () => {
    const base = await listen();
    const status = await new Promise((resolve, reject) => {
      const req = http.request(`${base}?wait=8000`, { headers: { Host: 'evil.test', 'If-None-Match': '"v1"' } }, (res) => {
        res.resume();
        res.on('end', () => resolve(res.statusCode));
      });
      req.on('error', reject);
      req.end();
    });
    expect(status).toBe(403);
    expect(answersWait.size()).toBe(0);
  });
});

describe('слоты: долгий опрос (?wait=)', () => {
  let version;
  let dock;
  let slotsWait;
  let servers;
  let logged;

  beforeEach(() => {
    version = 'v1';
    dock = { count: 1, svg: () => '<svg/>', frame: vi.fn(() => ({ version, slots: [{ slot: 1, svg: `<svg>${version}</svg>` }] })) };
    // Частота в тесте короче настоящих 2 с, логика та же.
    slotsWait = createAnswersWait({ frame: () => dock.frame(), checkMs: 50, rebuildMs: 50 });
    servers = [];
    logged = [];
  });
  afterEach(() => {
    slotsWait.stop();
    servers.forEach((server) => server.close());
  });

  async function listen(opts = {}) {
    const server = startHttpServer({
      router: { dispatch: vi.fn() }, port: 0, log: (msg) => logged.push(msg), dock, slotsWait, ...opts,
    });
    servers.push(server);
    await new Promise((resolve) => server.once('listening', resolve));
    return `http://127.0.0.1:${server.address().port}/claude-wt/slots`;
  }

  const same = (v = 'v1') => ({ headers: { 'If-None-Match': `"${v}"` } });

  it('без wait — как раньше: 200 с прежним телом, затем 304; признак X-Slots-Wait на обоих', async () => {
    const base = await listen();
    const first = await fetch(base);
    expect(first.status).toBe(200);
    expect(first.headers.get('x-slots-wait')).toBe('10000');
    expect(await first.json()).toEqual({ version: 'v1', count: 1, slots: [{ slot: 1, svg: '<svg>v1</svg>' }] });
    const again = await fetch(base, same());
    expect(again.status).toBe(304);
    expect(again.headers.get('x-slots-wait')).toBe('10000');
    expect(slotsWait.size()).toBe(0);
  });

  it('служба без slotsWait — признака нет, wait не держит', async () => {
    const base = await listen({ slotsWait: null });
    const res = await fetch(`${base}?wait=8000`, same());
    expect(res.status).toBe(304);
    expect(res.headers.get('x-slots-wait')).toBe(null);
  });

  it('wait и та же версия — держит до смены кадра, затем 200 с новым кадром', async () => {
    const base = await listen();
    const pending = fetch(`${base}?wait=8000`, same());
    await vi.waitFor(() => expect(slotsWait.size()).toBe(1));
    version = 'v2';
    const res = await pending;
    expect(res.status).toBe(200);
    expect(res.headers.get('etag')).toBe('"v2"');
    expect(res.headers.get('x-slots-wait')).toBe('10000');
    expect(await res.json()).toEqual({ version: 'v2', count: 1, slots: [{ slot: 1, svg: '<svg>v2</svg>' }] });
  });

  it('wait истёк — 304 с прежней версией', async () => {
    const base = await listen();
    const res = await fetch(`${base}?wait=150`, same());
    expect(res.status).toBe(304);
    expect(res.headers.get('etag')).toBe('"v1"');
    expect(slotsWait.size()).toBe(0);
  });

  it('wait и другая версия или без If-None-Match — 200 сразу; wait не число — без ожидания', async () => {
    const base = await listen();
    expect((await fetch(`${base}?wait=8000`, same('v0'))).status).toBe(200);
    expect((await fetch(`${base}?wait=8000`)).status).toBe(200);
    expect((await fetch(`${base}?wait=abc`, same())).status).toBe(304);
    expect(slotsWait.size()).toBe(0);
  });

  it('клиент закрыл соединение — ждущий снят', async () => {
    const base = await listen();
    const ctl = new AbortController();
    const pending = fetch(`${base}?wait=8000`, { ...same(), signal: ctl.signal }).catch((e) => e.name);
    await vi.waitFor(() => expect(slotsWait.size()).toBe(1));
    ctl.abort();
    expect(await pending).toBe('AbortError');
    await vi.waitFor(() => expect(slotsWait.size()).toBe(0));
    expect(logged.filter((l) => /error/i.test(l))).toEqual([]);
  });

  it('frame() бросил во время ожидания — 500, следующий запрос работает', async () => {
    const base = await listen();
    const pending = fetch(`${base}?wait=8000`, same());
    await vi.waitFor(() => expect(slotsWait.size()).toBe(1));
    dock.frame.mockImplementationOnce(() => { throw new Error('сбой слотов'); });
    const res = await pending;
    expect(res.status).toBe(500);
    expect(logged.some((l) => l.includes('сбой слотов'))).toBe(true);
    expect((await fetch(base)).status).toBe(200);
  });

  it('poke будит ждущего раньше срока сборки', async () => {
    slotsWait.stop();
    slotsWait = createAnswersWait({ frame: () => dock.frame(), checkMs: 5000, rebuildMs: 5000 });
    const base = await listen();
    const pending = fetch(`${base}?wait=8000`, same());
    await vi.waitFor(() => expect(slotsWait.size()).toBe(1));
    const startedAt = Date.now();
    version = 'v3';
    slotsWait.poke();
    expect((await pending).headers.get('etag')).toBe('"v3"');
    expect(Date.now() - startedAt).toBeLessThan(1000);
  });
});

describe('озвучка: POST /claude-wt/say', () => {
  async function listenSay(dispatch) {
    const router = { dispatch };
    const server = startHttpServer({ router, port: 0, log: () => {} });
    await new Promise((resolve) => server.once('listening', resolve));
    return { server, base: `http://127.0.0.1:${server.address().port}/claude-wt/say` };
  }

  it('путь ведёт в claude-say', () => {
    expect(routeToCommand('/claude-wt/say')).toBe('claude-say');
    expect(routeToCommand('/claude-wt/audio')).toBe(null);
  });

  it('тело доходит до команды, ответ — сразу с позицией', async () => {
    let got;
    const { server, base } = await listenSay(async (command, body) => {
      got = { command, body };
      return { ok: true, result: { ok: true, queued: true, position: 1 } };
    });
    const res = await fetch(base, { method: 'POST', body: JSON.stringify({ text: 'Смержить PR #81?', id: 'q1' }) });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, queued: true, position: 1 });
    expect(got).toEqual({ command: 'claude-say', body: { text: 'Смержить PR #81?', id: 'q1' } });
    server.close();
  });

  it('аудио под пределом доходит до команды', async () => {
    let got;
    const { server, base } = await listenSay(async (command, body) => {
      got = body;
      return { ok: true, result: { ok: true, queued: true, position: 1 } };
    });
    const data = 'A'.repeat(4 * 1024 * 1024);
    const res = await fetch(base, { method: 'POST', body: JSON.stringify({ text: 'Вопрос', audio: { format: 'mp3', data } }) });
    expect(res.status).toBe(200);
    expect(got.audio.data.length).toBe(data.length);
    server.close();
  });

  it('отказ команды — 200 с {ok:false, error}', async () => {
    const { server, base } = await listenSay(async () => ({ ok: true, result: { ok: false, error: 'say disabled' } }));
    const res = await fetch(base, { method: 'POST', body: '{"text":"x"}' });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: false, error: 'say disabled' });
    server.close();
  });

  it('тело больше предела (аудио > 5 МБ в base64) — 413 до разбора, команда не зовётся', async () => {
    const dispatch = vi.fn();
    const { server, base } = await listenSay(dispatch);
    const res = await fetch(base, { method: 'POST', body: JSON.stringify({ audio: { format: 'mp3', data: 'A'.repeat(MAX_SAY_BODY_BYTES) } }) });
    expect(res.status).toBe(413);
    expect(await res.json()).toEqual({ ok: false, error: 'too large' });
    expect(dispatch).not.toHaveBeenCalled();
    server.close();
  });

  it('предел только у озвучки: большое тело другой команды доходит', async () => {
    const dispatch = vi.fn(async () => ({ ok: true }));
    const router = { dispatch };
    const server = startHttpServer({ router, port: 0, log: () => {} });
    await new Promise((resolve) => server.once('listening', resolve));
    const res = await fetch(`http://127.0.0.1:${server.address().port}/claude-wt/cache-warn`, {
      method: 'POST', body: JSON.stringify({ pad: 'x'.repeat(200 * 1024) }),
    });
    expect(res.status).toBe(200);
    expect(dispatch).toHaveBeenCalled();
    server.close();
  });
});

describe('вид окна Answer: /claude-wt/answer-window', () => {
  let accept;
  let dispatch;
  let server;
  let url;

  beforeEach(async () => {
    accept = vi.fn((body) => body.ok === true);
    dispatch = vi.fn(async () => ({ ok: true }));
    server = startHttpServer({ router: { dispatch }, port: 0, log: () => {}, answerWindow: { accept } });
    await new Promise((resolve) => server.once('listening', resolve));
    url = `http://127.0.0.1:${server.address().port}/claude-wt/answer-window`;
  });
  afterEach(() => server.close());

  const post = (body) => fetch(url, { method: 'POST', body });

  it('принятое тело — 204, кривое — 400, больше 4 КБ — 413; роутер не зовётся', async () => {
    expect((await post('{"ok":true}')).status).toBe(204);
    expect((await post('{"ok":false}')).status).toBe(400);
    expect((await post('{')).status).toBe(400);
    expect((await post(JSON.stringify({ ok: true, pad: 'x'.repeat(5000) }))).status).toBe(413);
    expect((await fetch(url)).status).toBe(405);
    expect(dispatch).not.toHaveBeenCalled();
  });

  it('не с этой машины — 403, тело не принято', async () => {
    const status = await new Promise((resolve, reject) => {
      const req = http.request(url, { method: 'POST', headers: { Host: 'evil.test' } }, (res) => resolve(res.statusCode));
      req.on('error', reject);
      req.end('{"ok":true}');
    });
    expect(status).toBe(403);
    expect(accept).not.toHaveBeenCalled();
  });
});

describe('прямоугольник зоны: GET /claude-wt/zone-rect', () => {
  const RECT = { x: 3881, y: 0, width: 1879, height: 1700 };
  let zoneRect;
  let dispatch;
  let logged;
  let servers;

  beforeEach(() => {
    zoneRect = vi.fn(() => ({ rect: RECT }));
    dispatch = vi.fn(async () => ({ ok: true }));
    logged = [];
    servers = [];
  });
  afterEach(() => servers.forEach((server) => server.close()));

  async function listen(deps = { zoneRect }) {
    const server = startHttpServer({ router: { dispatch }, port: 0, log: (m) => logged.push(m), ...deps });
    servers.push(server);
    await new Promise((resolve) => server.once('listening', resolve));
    return { server, base: `http://127.0.0.1:${server.address().port}/claude-wt/zone-rect` };
  }

  it('200 с rect; номера приходят числами', async () => {
    const { base } = await listen();
    const res = await fetch(`${base}?monitor=2&position=1`);
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(await res.json()).toEqual({ ok: true, rect: RECT });
    expect(zoneRect.mock.calls).toEqual([[{ monitor: 2, position: 1 }]]);
    expect(dispatch).not.toHaveBeenCalled();
  });

  it('зоны или монитора нет — 404 с причиной', async () => {
    zoneRect.mockReturnValue({ error: 'monitor 3 is not connected' });
    const { base } = await listen();
    const res = await fetch(`${base}?monitor=3&position=1`);
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ ok: false, error: 'monitor 3 is not connected' });
  });

  it.each([
    '', '?monitor=1', '?position=1', '?monitor=0&position=1', '?monitor=1&position=-1',
    '?monitor=1.5&position=1', '?monitor=1&position=a', '?monitor=1e0&position=1', '?monitor=&position=1',
  ])('кривые параметры «%s» — 400', async (query) => {
    const { base } = await listen();
    const res = await fetch(`${base}${query}`);
    expect(res.status).toBe(400);
    expect((await res.json()).ok).toBe(false);
    expect(zoneRect).not.toHaveBeenCalled();
  });

  it('не с этой машины или с чужим Host — 403', async () => {
    const { server } = await listen();
    for (const [remoteAddress, host] of [['192.168.1.5', '127.0.0.1:9722'], ['127.0.0.1', 'evil.example:9722']]) {
      const status = await new Promise((resolve) => {
        const res = { writeHead(code) { this.code = code; }, end() { resolve(this.code); } };
        server.emit('request', {
          method: 'GET', url: '/claude-wt/zone-rect?monitor=1&position=1', headers: { host }, socket: { remoteAddress },
        }, res);
      });
      expect(status).toBe(403);
    }
    expect(zoneRect).not.toHaveBeenCalled();
  });

  it('POST — 405, без zoneRect — 404, исключение — 500 без подробностей', async () => {
    const { base } = await listen();
    expect((await fetch(`${base}?monitor=1&position=1`, { method: 'POST' })).status).toBe(405);
    const without = await listen({});
    expect((await fetch(`${without.base}?monitor=1&position=1`)).status).not.toBe(200);
    zoneRect.mockImplementation(() => { throw new Error('boom'); });
    const res = await fetch(`${base}?monitor=1&position=1`);
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: 'Internal error' });
    expect(logged.join('\n')).toContain('boom');
    expect(dispatch).not.toHaveBeenCalled();
  });
});

describe('вход на сайт: /claude-wt/login', () => {
  let server;
  let base;
  let dispatch;
  let logged;
  let sent;

  beforeEach(async () => {
    logged = [];
    sent = [];
    dispatch = vi.fn(async () => ({ ok: true }));
    const loginRequests = createLoginRequests({
      sendToPicker: async (m) => { sent.push(m); return { ok: true }; },
      newId: () => 'req-1',
      log: (line) => logged.push(line),
    });
    server = startHttpServer({ router: { dispatch }, port: 0, log: (line) => logged.push(line), loginRequests });
    await new Promise((resolve) => server.once('listening', resolve));
    base = `http://127.0.0.1:${server.address().port}/claude-wt/login`;
  });
  afterEach(() => server.close());

  const call = (path, { method = 'GET', body, host } = {}) => new Promise((resolve, reject) => {
    const req = http.request(`${base}${path}`, { method, headers: host ? { Host: host } : {} }, (res) => {
      let raw = '';
      res.on('data', (c) => { raw += c; });
      res.on('end', () => resolve([res.statusCode, raw ? JSON.parse(raw) : null]));
    });
    req.on('error', reject);
    req.end(typeof body === 'string' ? body : body && JSON.stringify(body));
  });
  const post = (path, body, host) => call(path, { method: 'POST', body, host });
  const ask = { id: 's1', who: 'fix-parser', service: 'demo-admin', reason: 'secret-reason' };
  // CLI приходит по сети: loopback и местный Host ему не требуются.
  const REMOTE = 'window-host.example:9722';

  it('просьба, pending, итог пикера, done — без роутера и без причины в журнале', async () => {
    expect(await post('', ask, REMOTE)).toEqual([200, { ok: true, request: 'req-1' }]);
    expect(await call('?request=req-1', { host: REMOTE })).toEqual([200, { ok: true, state: 'pending' }]);
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0].login.reason).toBe('secret-reason');
    expect(await post('/result', { request: 'req-1', result: 'signed_in' })).toEqual([200, { ok: true }]);
    expect(await call('?request=req-1', { host: REMOTE })).toEqual([200, { ok: true, state: 'done', result: 'signed_in' }]);
    expect(dispatch).not.toHaveBeenCalled();
    expect(logged.join('\n')).not.toContain('secret-reason');
  });

  it('отмена по сети', async () => {
    await post('', ask, REMOTE);
    expect(await post('', { id: 's1', cancel: 'req-1' }, REMOTE)).toEqual([200, { ok: true }]);
    expect((await call('?request=req-1'))[1].state).toBe('done');
  });

  it('список сервисов: пикер кладёт, CLI читает по сети', async () => {
    expect(await post('/services', [{ name: 'demo-admin', title: 'Demo admin' }])).toEqual([200, { ok: true }]);
    expect(await call('/services', { host: REMOTE })).toEqual([200, { ok: true, services: [{ name: 'demo-admin', title: 'Demo admin' }] }]);
  });

  it('итог и список сервисов — только с этой машины: чужому 403', async () => {
    await post('', ask);
    expect((await post('/result', { request: 'req-1', result: 'signed_in' }, REMOTE))[0]).toBe(403);
    expect((await post('/result/', { request: 'req-1', result: 'signed_in' }, REMOTE))[0]).toBe(403);
    expect((await post('/services', [{ name: 'evil' }], REMOTE))[0]).toBe(403);
    expect((await call('?request=req-1'))[1]).toEqual({ ok: true, state: 'pending' });
    expect((await call('/services'))[1].services).toEqual([]);
  });

  it('неизвестный итог и кривые тела — 400, больше 4 КБ — 413; в журнале нет тела', async () => {
    await post('', ask);
    expect((await post('/result', { request: 'req-1', result: 'hunter2' }))[0]).toBe(400);
    expect((await post('/services', { name: 'x' }))[0]).toBe(400);
    expect((await post('', { id: 's1' }))[0]).toBe(400);
    // Текст ошибки разбора JSON цитирует тело: ни в ответ, ни в журнал он не идёт.
    const [status, body] = await post('', 'secret-reason {');
    expect(status).toBe(400);
    expect(JSON.stringify(body)).not.toContain('secret');
    expect((await post('', { ...ask, pad: 'x'.repeat(5000) }))[0]).toBe(413);
    expect(logged.join('\n')).not.toMatch(/secret-reason|hunter2/);
    expect(dispatch).not.toHaveBeenCalled();
  });

  it('без request — 400, чужой метод — 405, чужой путь — 404', async () => {
    expect((await call(''))[0]).toBe(400);
    expect((await call('', { method: 'PUT' }))[0]).toBe(405);
    expect((await call('/result'))[0]).toBe(405);
    expect((await post('/nope', {}))[0]).toBe(404);
  });
});
