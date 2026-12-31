import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { indexBellMailCandidates, resolveBellMailTitles } from '../claude-wt/bell-mail-helpers.js';

// Клиент подменяем целиком: настоящий connectMqtt лезет в брокер, а проверять
// надо ровно то, что решает служба, — топики, завещание и разбор входящих.
const connectMqtt = vi.hoisted(() => vi.fn());
vi.mock('./client.js', async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, connectMqtt };
});

const { startService: startRealService, HTTP_ONLY_COMMANDS } = await import('./service.js');
const { netReads } = await import('../claude-wt/net-reads.js');

const ENV = { W11M_MQTT_HOST: 'mqtt.lan', W11M_MQTT_BASE: 'home/room/pc/windows' };

/** Минимальный winMan: службе от него на старте нужен только конфиг окон. */
function fakeWinMan() {
  return {
    getWindows: () => [],
    getConfig: () => ({}),
  };
}

// Служба всегда поднимает http-слушатель, и тесту, который забыл её
// остановить, не должно доставаться EADDRINUSE от предыдущего: порт — 0
// (любой свободный), а закрывает его общий afterEach ниже.
let startedServices = [];
let profile;

function startService(options) {
  const service = startRealService({
    ...options,
    bellMailFile: options.bellMailFile ?? path.join(profile, `bell-mail-${startedServices.length}`),
    ...(options.autoExtendFile === undefined ? { autoExtendFile: null } : {}),
  });
  startedServices.push(service);
  return service;
}

function setup({ env = ENV, config = {}, writeLink = () => {}, ...overrides } = {}) {
  const published = [];
  const logged = [];
  const handlers = {};
  const client = {
    publish: (topic, payload, opts) => published.push({ topic, payload, opts }),
    on: (event, fn) => { handlers[event] = fn; },
    end: vi.fn(),
  };
  let args = null;
  connectMqtt.mockImplementation((a) => { args = a; return client; });

  const winMan = {
    // Экспорт в HA гасим: он ходит в окна, а здесь проверяется не он.
    claudeWtSessions: () => ({ ok: true, sessions: [] }),
    storeWindows: vi.fn(),
    reloadConfigs: vi.fn(() => ({})),
    // Сторожа демона по умолчанию не заводим: у него свой файл с тестами.
    getClaudeWtConfig: () => ({ enabled: false }),
    getStats: vi.fn(() => ({ total: 0, byApp: {} })),
    placeWindowOnOpen: vi.fn().mockResolvedValue(undefined),
    stopPlaceNewWindows: vi.fn(),
    ...overrides.winMan,
  };
  const service = startService({
    winMan,
    config: { homeassistant: { enabled: false }, httpPort: 0, ...config },
    log: (message, level = 'info') => logged.push(`${level}: ${message}`),
    env,
    writeLink,
    listPanes: async () => [{ pane_id: 7, title: 'co-mail' }],
    bellMailFile: overrides.bellMailFile,
  });
  return { service, published, logged, handlers, client, winMan, args: () => args };
}

beforeEach(() => {
  connectMqtt.mockReset();
  profile = fs.mkdtempSync(path.join(os.tmpdir(), 'mqtt-service-test-'));
});

afterEach(async () => {
  await Promise.all(startedServices.map(service => service.stop()));
  startedServices = [];
  fs.rmSync(profile, { recursive: true, force: true });
});

const MAIL = {
  operation: 'prepare', protocol: 2, generation: 1,
  sessionId: 'a0000000-0000-4000-8000-000000000001',
  letterId: 'b0000000-0000-4000-8000-000000000001',
  attemptId: 'c0000000-0000-4000-8000-000000000001',
  promptHash: 'f'.repeat(64),
};
const ACT = { ...MAIL, operation: 'activateV2', get deadlineAt() { return Date.now() + 750; }, turnId: 'turn-a' };

async function post(service, route, body) {
  const res = await fetch(`http://127.0.0.1:${service.httpPort()}/claude-wt/${route}`, {
    method: 'POST', body: JSON.stringify(body),
  });
  expect(res.status).toBe(200);
  return res.json();
}

function mailWindows({ otherTerminal = false } = {}) {
  const candidates = indexBellMailCandidates([
    { id: MAIL.sessionId, title: 'co-mail', live: true, vendor: 'codex' },
  ]);
  return {
    hasTaskbarControl: () => true,
    getVisibleWindowIds: () => otherTerminal ? [17, 18] : [17],
    getWindowById: id => ({
      path: id === 17 ? 'C:/wezterm/wezterm-gui.exe' : 'C:/WindowsTerminal.exe',
      processId: id === 17 ? 42 : 43,
      getTitle: () => 'co-mail',
    }),
    isTerminalWindow: window => /WindowsTerminal\.exe$/i.test(window.path),
    claudeWtWindowAgents: (windows, onMailTitles, bellWindows = windows) => {
      onMailTitles?.(resolveBellMailTitles(bellWindows, candidates));
      return [];
    },
    setTaskbarProgress() {},
    flashWindow() {},
  };
}

it('does not mute a WezTerm window with a title also shown in Windows Terminal', async () => {
  const file = path.join(profile, 'mail');
  const { service } = setup({ bellMailFile: file, winMan: mailWindows({ otherTerminal: true }) });
  await vi.waitFor(() => expect(service.httpPort()).toBeGreaterThan(0));
  expect(await post(service, 'bell-mail', MAIL)).toMatchObject({ applied: true });
  expect(await post(service, 'bell-mail', ACT)).toMatchObject({ applied: false, state: 'loud' });
  expect(fs.existsSync(file)).toBe(false);
});

it('preserves newer mail across delayed resume cleanup generation retries over HTTP', async () => {
  const file = path.join(profile, 'mail');
  const { service } = setup({ bellMailFile: file, winMan: mailWindows() });
  await vi.waitFor(() => expect(service.httpPort()).toBeGreaterThan(0));
  const send = body => post(service, 'bell-mail', body);
  const human = { operation: 'human', sessionId: MAIL.sessionId, turnId: 'resume-old' };
  const late = { ...human, generation: 1 };
  expect(await send({ ...MAIL, generation: 2 })).toMatchObject({ applied: true, generation: 2 });
  expect(await send(late)).toMatchObject({ ...late, ok: true, applied: true, reason: 'superseded', state: 'loud' });
  expect(await send({ ...ACT, generation: 2 })).toMatchObject({ applied: true, state: 'active' });
  const published = fs.readFileSync(file, 'utf8');
  expect(await send(late)).toMatchObject({ ...late, ok: true, applied: true, reason: 'superseded', state: 'active' });
  expect(fs.readFileSync(file, 'utf8')).toBe(published);
  const result = await send(human);
  expect(result).toMatchObject({ ...human, ok: true, applied: true, state: 'loud' });
  expect(result).not.toHaveProperty('generation');
  expect(fs.existsSync(file)).toBe(false);
});

it('dispatches bell-mail only through HTTP and clears it before taskbar-release replies', async () => {
  const file = path.join(profile, 'mail');
  const { service, args } = setup({ bellMailFile: file, winMan: mailWindows() });
  await vi.waitFor(() => expect(service.httpPort()).toBeGreaterThan(0));
  expect(HTTP_ONLY_COMMANDS.has('claude-bell-mail')).toBe(true);
  await args().onCommand('claude-bell-mail', JSON.stringify(MAIL));
  expect(await post(service, 'bell-mail', ACT)).toMatchObject({ applied: false, state: 'loud' });
  const attemptId = 'c0000000-0000-4000-8000-000000000002';
  expect(await post(service, 'bell-mail', { ...MAIL, attemptId })).toMatchObject({ applied: true });
  expect(await post(service, 'bell-mail', { ...ACT, attemptId, turnId: 'turn-b' })).toMatchObject({ applied: true });
  expect(fs.readFileSync(file, 'utf8')).toContain('\t42\t7\tco-mail');
  expect(await post(service, 'taskbar-release', { startedAt: 9e15 })).toMatchObject({ ok: true });
  expect(fs.existsSync(file)).toBe(false);
  expect(await post(service, 'bell-mail', MAIL)).toMatchObject({ applied: false });
});

it('arms no writer on a blocked HTTP port, and a live profile owner excludes another port', async () => {
  const file = path.join(profile, 'mail');
  const blocker = setup().service;
  await vi.waitFor(() => expect(blocker.httpPort()).toBeGreaterThan(0));
  fs.writeFileSync(file, 'stale sentinel');
  const failed = setup({ bellMailFile: file, config: { httpPort: blocker.httpPort() } });
  await vi.waitFor(() => expect(failed.logged.some(message => message.includes('EADDRINUSE'))).toBe(true));
  expect(fs.readFileSync(file, 'utf8')).toBe('stale sentinel');
  expect(fs.existsSync(file + '.lock')).toBe(false);
  const owner = setup({ bellMailFile: file, winMan: mailWindows() }).service;
  await vi.waitFor(() => expect(owner.httpPort()).toBeGreaterThan(0));
  await post(owner, 'bell-mail', MAIL);
  expect(await post(owner, 'bell-mail', ACT)).toMatchObject({ applied: true });
  const current = fs.readFileSync(file, 'utf8');
  const other = setup({ bellMailFile: file }).service;
  await vi.waitFor(() => expect(other.httpPort()).toBeGreaterThan(0));
  expect(await post(other, 'bell-mail', MAIL)).toMatchObject({ applied: false });
  await other.stop();
  expect(fs.readFileSync(file, 'utf8')).toBe(current);
});

describe('startService', () => {
  it('фоновые чтения включены до первых тиков и выключаются вместе со службой', () => {
    const seen = [];
    expect(netReads()).toBe(null);
    const { service } = setup({
      winMan: {
        hasTaskbarControl: () => {
          seen.push(netReads() !== null);
          return false;
        },
      },
    });
    expect(seen).toEqual([true]);
    expect(netReads()).not.toBe(null);
    service.stop();
    expect(netReads()).toBe(null);
  });

  it('без хоста или базы поднимается только http, mqtt-клиент — нет', () => {
    const { logged } = setup({ env: {} });
    expect(connectMqtt).not.toHaveBeenCalled();
    expect(logged[0]).toMatch(/не заданы/);
  });

  it('непонятый адрес брокера — тоже только http, с причиной в логе', () => {
    const { logged } = setup({ env: { ...ENV, W11M_MQTT_HOST: 'ws://broker.example' } });
    expect(connectMqtt).not.toHaveBeenCalled();
    expect(logged[0]).toMatch(/^error: .*W11M_MQTT_HOST "ws:\/\/broker.example" не разобран/);
    expect(logged[1]).toMatch(/^warn: .*брокер не настроен/);
  });

  it('уведомления уходят на общую базу брокера, а не на нашу', async () => {
    // Подписчик — windows-mqtt/src/modules/notify.js — слушает
    // home/room/pc/notify/notify. Публикация в home/room/pc/windows/notify/notify
    // не доходила ни до кого, и собственное эхо служба тоже отбрасывала:
    // commandFromTopic глушит всё с косой чертой.
    const { published, args } = setup();
    await args().onCommand('claude-focus', '{"id":"нет-такой"}', 'home/room/pc/windows/claude-focus');
    expect(published.map((p) => p.topic)).toContain('home/room/pc/notify/notify');
  });

  it('W11M_MQTT_NOTIFY_TOPIC перебивает топик уведомлений', async () => {
    const { published, args } = setup({ env: { ...ENV, W11M_MQTT_NOTIFY_TOPIC: 'ha/notify' } });
    await args().onCommand('claude-focus', '{"id":"нет-такой"}');
    expect(published.map((p) => p.topic)).toContain('ha/notify');
  });

  it('подтверждение сохранения раскладки идёт в <base>/<command>/done', async () => {
    const { published, args } = setup();
    await args().onCommand('store', '');
    expect(published).toContainEqual(
      expect.objectContaining({ topic: 'home/room/pc/windows/store/done', payload: '1' }));
  });

  it('завещание снимает доступность в Home Assistant', () => {
    const { args } = setup();
    expect(args().will).toEqual({
      topic: 'home/room/pc/windows/claude/availability',
      payload: 'offline',
      retain: true,
      qos: 0,
    });
  });

  it('входящее пишется в лог до разбора', async () => {
    const { logged, args } = setup();
    await args().onCommand('store', '{"a":1}', 'home/room/pc/windows/store');
    expect(logged).toContain('info: < home/room/pc/windows/store: {"a":1}');
  });

  it('claude-taskbar-release по MQTT не исполняется: только http', async () => {
    // Публикация в <base>/claude-taskbar-release (тем более retained) выключала
    // бы прятание до перезапуска — на каждом старте службы.
    const { logged, args } = setup();
    await args().onCommand('claude-taskbar-release', '{"startedAt":9e15}', 'home/room/pc/windows/claude-taskbar-release');
    expect(logged).toContain('warn: MQTT claude-taskbar-release: только по http — пропущено');
    expect(logged.filter(l => l.startsWith('warn:') || l.startsWith('error:'))).toHaveLength(1);
  });

  it('claude-say по MQTT не исполняется: только http, текст в журнале укорочен', async () => {
    expect(HTTP_ONLY_COMMANDS.has('claude-say')).toBe(true);
    const { logged, args } = setup();
    await args().onCommand('claude-say', JSON.stringify({ text: `секрет ${'ж'.repeat(500)}` }), 'home/room/pc/windows/claude-say');
    expect(logged).toContain('warn: MQTT claude-say: только по http — пропущено');
    expect(logged.join('\n')).not.toContain('ж'.repeat(200));
  });

  it('команды паузы входящих только по http: набор и MQTT-отказ', async () => {
    // Retained-сообщение на <base>/# повторяло бы паузу на каждом старте.
    for (const command of ['inbox-pause', 'inbox-resume', 'inbox-status']) {
      expect(HTTP_ONLY_COMMANDS.has(command)).toBe(true);
    }
    const lines = [];
    const { service, logged, args } = setup({ writeLink: (line) => lines.push(line) });
    const before = lines.length;
    await args().onCommand('inbox-pause', '{"minutes":5}', 'home/room/pc/windows/inbox-pause');
    expect(logged).toContain('warn: MQTT inbox-pause: только по http — пропущено');
    expect(lines).toHaveLength(before);
    // Пауза не поставилась: состояние по http прежнее.
    const status = await (await fetch(`http://127.0.0.1:${service.httpPort()}/inbox/status`, { method: 'POST', body: '{}' })).json();
    expect(status).toEqual({ ok: true, paused: false, until: null });
  });

  it('карточка-уведомление: принята по http, видна скину и уходит с закрытой сессией', async () => {
    let live = true;
    const { service } = setup({ winMan: { claudeWtDumpSession: () => ({ live }) } });
    await vi.waitFor(() => expect(service.httpPort()).toBeGreaterThan(0));
    const card = { id: 's1', who: 'w11m', type: 'busy', text: 'Проверяю', ttlMs: 60_000 };
    expect(await post(service, 'notify-card', card)).toEqual({ ok: true, shown: true, count: 1 });
    const desktop = async () => (await fetch(`http://127.0.0.1:${service.httpPort()}/claude-wt/notify-card/desktop`)).text();
    expect(await desktop()).toMatch(/^busy\n176,106,53\nw11m\n/);
    live = false;
    expect(await desktop()).toMatch(/^none\n/);
  });

  it('вход на сайт: очередь поднята вместе со службой, без пикера — отказ, а не ожидание', async () => {
    const { service } = setup();
    await vi.waitFor(() => expect(service.httpPort()).toBeGreaterThan(0));
    const base = `http://127.0.0.1:${service.httpPort()}/claude-wt/login`;
    const asked = await post(service, 'login', { id: 's1', who: 'w11m', service: 'demo-admin', reason: 'check' });
    expect(asked).toEqual({ ok: true, request: expect.any(String) });
    // Канала пикера здесь нет (не Windows) или пикер не запущен.
    await vi.waitFor(async () => expect(await (await fetch(`${base}?request=${asked.request}`)).json())
      .toEqual({ ok: true, state: 'done', result: 'error' }), { timeout: 8000 });
  });

  it('на старте трею уходит строка «пауза снята»', () => {
    const lines = [];
    setup({ writeLink: (line) => lines.push(line) });
    expect(lines).toContain('@@w11m-inbox {"paused":false}');
  });

  it('пауза по http меняет состояние и пишет строку трею; resume — снимает', async () => {
    const lines = [];
    const { service } = setup({ writeLink: (line) => lines.push(line) });
    const base = `http://127.0.0.1:${service.httpPort()}/inbox`;
    const paused = await (await fetch(`${base}/pause`, { method: 'POST', body: '{}' })).json();
    expect(paused).toEqual({ ok: true, paused: true, until: null });
    expect(lines).toContain('@@w11m-inbox {"paused":true}');
    const resumed = await (await fetch(`${base}/resume`, { method: 'POST', body: '{}' })).json();
    expect(resumed).toEqual({ ok: true, paused: false, until: null });
    expect(lines.filter((l) => l === '@@w11m-inbox {"paused":false}').length).toBeGreaterThanOrEqual(2);
    const bad = await fetch(`${base}/pause`, { method: 'POST', body: '{"minutes":0}' });
    expect(bad.status).toBe(400);
  });

  it('провалившийся вызов виден в логе', async () => {
    const { logged, args } = setup();
    await args().onCommand('не-команда', '', 'home/room/pc/windows/не-команда');
    expect(logged).toContain('warn: MQTT не-команда: unknown command: не-команда');
  });

  it('чужие команды модуля power логируются, но не ругаются', async () => {
    // Топики sleep/restart/shutdown лежат под нашей же базой, обработчиков им
    // здесь взяться неоткуда, и warn на каждое засыпание забивал бы лог.
    const { logged, args } = setup();
    for (const command of ['sleep', 'restart', 'restart_restore', 'shutdown']) {
      await args().onCommand(command, '', `home/room/pc/windows/${command}`);
    }
    expect(logged.filter((l) => l.startsWith('warn:'))).toEqual([]);
    expect(logged).toContain('info: < home/room/pc/windows/sleep: ');
  });

  it('статистика окон уходит по подключению и в свой топик', () => {
    // publishStatsTopic на этой машине — state/pc/windows, и под базой окон он
    // не лежит: выводить его из базы нельзя.
    const { published, handlers, service } = setup({
      config: { publishStats: true, publishStatsTopic: 'state/pc/windows' },
    });
    handlers.connect();
    expect(published).toContainEqual(
      expect.objectContaining({ topic: 'state/pc/windows/total', payload: '0' }));
    service.stop();
  });

  it('без publishStats статистика не публикуется', () => {
    const { published, handlers, service } = setup();
    handlers.connect();
    expect(published.filter((p) => p.topic.includes('/total'))).toEqual([]);
    service.stop();
  });

  it('placeWindowOnOpen включает расстановку новых окон', async () => {
    const { winMan, service } = setup({ config: { placeWindowOnOpen: true } });
    await vi.waitFor(() => expect(winMan.placeWindowOnOpen).toHaveBeenCalled());
    service.stop();
    expect(winMan.stopPlaceNewWindows).toHaveBeenCalled();
  });

  it('сторож демона заведён службой и жалуется, когда смотреть не на что', () => {
    // claudeWt.windowsFile — единственный сигнал о живости демона из чужого
    // процесса; без него сторожу не по чему судить, и молчать об этом нельзя.
    // Но конфигурация эта законная и стоит по умолчанию, поэтому warn, а не
    // error: error-строка на каждом старте отучает читать error-строки.
    const { logged, service } = setup({
      winMan: {
        getClaudeWtConfig: () => ({ enabled: true, windowsFile: '' }),
        claudeWtHealth: () => ({ healthy: true }),
      },
    });
    expect(logged.some((l) => l.startsWith('warn:') && l.includes('windowsFile'))).toBe(true);
    service.stop();
  });

  it('stop() снимает доступность и закрывает соединение', () => {
    const { service, published, client, handlers } = setup({
      config: { homeassistant: { enabled: true, interval: 3600 } },
    });
    handlers.connect();
    service.stop();
    expect(published).toContainEqual(expect.objectContaining({
      topic: 'home/room/pc/windows/claude/availability', payload: 'offline',
    }));
    expect(client.end).toHaveBeenCalled();
  });

  // Ради этого вся правка: без брокера служба обязана подняться и слушать
  // http. Раньше функция выходила первой же строкой, и вместе с ней не
  // заводились ни автопостановщик, ни сторож демона.
  it('без настроек брокера служба всё равно поднимается и слушает http', async () => {
    const log = vi.fn();
    const service = startService({
      winMan: fakeWinMan(),
      config: { httpPort: 0 },
      log,
      env: {},
    });
    expect(service.httpPort()).toBeGreaterThan(0);
    expect(service.mqttConnected()).toBe(false);
    service.stop();
  });

  // Слоты нужны единственной команде — claude-focus-slot, — и приходит она с
  // панели, то есть по MQTT. Без брокера заглушка законна; с брокером она была
  // бы дырой, и ровно поэтому третьего процесса здесь нет.
  it('без брокера экспорт в Home Assistant остаётся заглушкой', () => {
    const service = startService({
      winMan: fakeWinMan(), config: { httpPort: 0 }, log: vi.fn(), env: {},
    });
    expect(service.haExport().slots()).toEqual([]);
    service.stop();
  });

  it('с блоком streamdock служба отдаёт картинку слота по http', async () => {
    // Сквозная проверка проводки: модули по отдельности уже проверены, а
    // забытый `dock` в одном из двух вызовов не виден ни одному из них.
    const winMan = {
      claudeWtSessions: () => ({
        ok: true,
        sessions: [{ id: 'aaa', title: 'alpha', cwd: '/home/popstas/projects/js/alpha', open: true, agentState: 'active', lastActivity: 1 }],
      }),
    };
    const service = startService({
      winMan,
      config: { httpPort: 0, streamdock: { enabled: true, slots: 5 } },
      log: () => {},
      env: {},
    });

    const res = await fetch(`http://127.0.0.1:${service.httpPort()}/claude-wt/slot/1.svg`);
    expect(res.status).toBe(200);
    expect(await res.text()).toContain('alpha');

    service.stop();
  });

  it('кнопки ответов есть вместе с доской; без блока streamdock их нет', async () => {
    const start = (config) => {
      const service = startService({
        winMan: { claudeWtSessions: () => ({ ok: true, sessions: [] }), getActiveWindowId: () => 0 },
        config: { httpPort: 0, ...config }, log: () => {}, env: {},
      });
      return `http://127.0.0.1:${service.httpPort()}/claude-wt/answers`;
    };

    const url = start({ streamdock: { enabled: true } });
    const res = await fetch(url);
    expect(res.status).toBe(200);
    const { version, keys } = await res.json();
    expect(keys.map(({ key }) => key)).toEqual([1, 2, 3, 4, 5, 6, 7]);
    // Окна нет — клавиши пустые, нажимать нечего.
    const press = await fetch(`${url}/1/press?v=${version}`, { method: 'POST' });
    expect(press.status).toBe(409);

    expect((await fetch(start({}))).status).toBe(405);
  });

  it('вид от пикера доезжает до клавиш ответов и слота, число непрочитанных — из ответов пикера', async () => {
    const service = startService({
      winMan: {
        claudeWtSessions: () => ({ ok: true, sessions: [{ id: 'sess-1', title: 'alpha', open: true, agentState: 'active' }] }),
        getActiveWindowId: () => 77,
        getWindowById: () => null,
      },
      config: { httpPort: 0, streamdock: { enabled: true, slots: 1 } }, log: () => {}, env: {},
    });
    const base = `http://127.0.0.1:${service.httpPort()}/claude-wt`;
    const keys = async () => (await (await fetch(`${base}/answers`)).json()).keys;
    const slot = async () => (await (await fetch(`${base}/slot/1.svg`)).text());
    expect((await keys())[5].svg).toContain('<text');
    expect(await slot()).not.toContain('stroke-width="6"');

    const view = {
      hwnd: 77, boot: 'b', seq: 1, id: 'sess-1', view: 'choices', letters: ['a'], n: 1, ready: false, last: null, field: '',
    };
    expect((await fetch(`${base}/answer-window`, { method: 'POST', body: JSON.stringify(view) })).status).toBe(204);
    expect((await keys())[0].svg).toContain('>1a<');
    expect(await slot()).toContain('stroke-width="6"');
  });

  it('ответы пикера отвечают и без блока streamdock: никто не ждёт — none', async () => {
    const service = startService({
      winMan: { claudeWtSessions: () => ({ ok: true, sessions: [] }), getActiveWindowId: () => 0 },
      config: { httpPort: 0 }, log: () => {}, env: {},
    });
    const res = await fetch(`http://127.0.0.1:${service.httpPort()}/claude-wt/session-answers`);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ id: null, kind: 'none', reason: 'никто не ждёт', waiting: [] });
  });

  it('долгий опрос кнопок ответов: признак, ожидание до смены окна, stop() отпускает ждущих', async () => {
    // Проводка answersWait: модуль и обработчик проверены отдельно, а забытый
    // параметр в одном из вызовов не виден ни одному из них.
    let active = 0;
    const service = startService({
      winMan: { claudeWtSessions: () => ({ ok: true, sessions: [] }), getActiveWindowId: () => active },
      config: { httpPort: 0, streamdock: { enabled: true } }, log: () => {}, env: {},
    });
    const url = `http://127.0.0.1:${service.httpPort()}/claude-wt/answers`;
    const first = await fetch(url);
    expect(first.headers.get('x-answers-wait')).toBe('10000');
    const { version } = await first.json();
    const startedAt = Date.now();
    const held = fetch(`${url}?wait=8000`, { headers: { 'If-None-Match': `"${version}"` } });
    await new Promise((resolve) => setTimeout(resolve, 150));
    // Окно сменилось — версия кадра новая (у окна без сессии вид тот же, но
    // hwnd в нём есть), ответ приходит на ближайшем тике сторожа.
    active = 77;
    const changed = await held;
    expect(changed.status).toBe(200);
    expect(changed.headers.get('etag')).not.toBe(`"${version}"`);
    expect(Date.now() - startedAt).toBeLessThan(1000);

    const etag = changed.headers.get('etag');
    const waiting = fetch(`${url}?wait=8000`, { headers: { 'If-None-Match': etag } });
    await new Promise((resolve) => setTimeout(resolve, 50));
    const stoppedAt = Date.now();
    service.stop();
    expect((await waiting).status).toBe(304);
    expect(Date.now() - stoppedAt).toBeLessThan(500);
  });

  it('долгий опрос слотов: признак, меню «ещё» будит ждущего сразу, stop() отпускает', async () => {
    // Проводка slotsWait и onChange доски: забытый параметр не виден тестам модулей.
    const sessions = [
      { id: 'head', title: 'head', cwd: '/x/head', open: true, agentState: 'active', lastActivity: 100 },
      { id: 'kid', title: 'kid', cwd: '/x/kid', open: true, agentState: 'active', lastActivity: 90, headId: 'head' },
    ];
    const service = startService({
      winMan: { claudeWtSessions: () => ({ ok: true, sessions, heads: { kid: 'head' } }), getActiveWindowId: () => 0 },
      config: { httpPort: 0, streamdock: { enabled: true } }, log: () => {}, env: {},
    });
    const base = `http://127.0.0.1:${service.httpPort()}/claude-wt`;
    const first = await fetch(`${base}/slots`);
    expect(first.headers.get('x-slots-wait')).toBe('10000');
    const { version } = await first.json();
    const held = fetch(`${base}/slots?wait=8000`, { headers: { 'If-None-Match': `"${version}"` } });
    await new Promise((resolve) => setTimeout(resolve, 50));
    const startedAt = Date.now();
    expect((await fetch(`${base}/answers/more?slot=1&v=${version}`, { method: 'POST' })).status).toBe(200);
    const changed = await held;
    expect(changed.status).toBe(200);
    expect(changed.headers.get('etag')).not.toBe(`"${version}"`);
    expect(Date.now() - startedAt).toBeLessThan(1000); // меньше SLOTS_REBUILD_MS: разбудило меню

    const waiting = fetch(`${base}/slots?wait=8000`, { headers: { 'If-None-Match': changed.headers.get('etag') } });
    await new Promise((resolve) => setTimeout(resolve, 50));
    const stoppedAt = Date.now();
    service.stop();
    expect((await waiting).status).toBe(304);
    expect(Date.now() - stoppedAt).toBeLessThan(500);
  });

  it('claude-cache-warn с wakes фильтрует /session-answers/waiting и сразу будит answersWait', async () => {
    const WEZ = 'C:\\Program Files\\WezTerm\\wezterm-gui.exe';
    const sessions = [
      { id: 's1', title: 'alpha', label: 'alpha', cwd: '/x/a', open: true, windowId: 10, agentState: 'review', agentSeen: false, lastActivity: 100 },
    ];
    const winMan = {
      hasTaskbarControl: () => true,
      getVisibleWindowIds: () => [10],
      getWindowById: (id) => (id === 10 ? { path: WEZ, processId: 42, getTitle: () => 'alpha' } : null),
      claudeWtWindowAgents: () => [{ id: 10, sessionId: 's1', agentState: 'review', agentSeen: false, agentUpdated: 100 }],
      setTaskbarProgress: () => {},
      flashWindow: () => {},
      claudeWtSessions: () => ({ ok: true, sessions }),
      getActiveWindowId: () => 0,
    };
    const service = startService({
      winMan, wakesFile: null,
      config: { httpPort: 0, streamdock: { enabled: true } }, log: () => {}, env: {},
    });
    try {
      const base = `http://127.0.0.1:${service.httpPort()}/claude-wt`;
      expect((await (await fetch(`${base}/session-answers/waiting`)).json()).waiting).toEqual([{ id: 's1', name: 'alpha' }]);

      const first = await fetch(`${base}/answers`);
      const { version } = await first.json();
      const held = fetch(`${base}/answers?wait=8000`, { headers: { 'If-None-Match': `"${version}"` } });
      await new Promise((resolve) => setTimeout(resolve, 50));

      const future = Math.floor(Date.now() / 1000) + 3600;
      const startedAt = Date.now();
      const res = await fetch(`${base}/cache-warn`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ from: 'test', warnMin: 0, sessions: [], wakes: [{ id: 's1', at: future, unread: true }] }),
      });
      expect(res.status).toBe(200);

      // Долгий опрос доски (счётчик на клавише 7 и «Ждёт меня») проснулся сразу.
      const changed = await held;
      expect(changed.status).toBe(200);
      expect(changed.headers.get('etag')).not.toBe(`"${version}"`);
      expect(Date.now() - startedAt).toBeLessThan(1000);
      expect((await (await fetch(`${base}/session-answers/waiting`)).json()).waiting).toEqual([]);
    } finally {
      await service.stop();
    }
  });

  it('claude-cache-warn с autoExtend гасит красный в /dashboard и /slots и будит slotsWait', async () => {
    const WEZ = 'C:\\Program Files\\WezTerm\\wezterm-gui.exe';
    const at = Math.floor(Date.now() / 1000) - 3000;
    const sessions = [
      {
        id: 's1', title: 'alpha', label: 'alpha', cwd: '/x/a', open: true, windowId: 10,
        agentState: 'idle', agentSeen: true, lastActivity: at,
        cacheAt: at, cacheOwn: { agentState: 'idle', agentUpdated: at },
      },
      {
        id: 's2', title: 'beta', label: 'beta', cwd: '/x/b', open: true, windowId: 11,
        agentState: 'idle', agentSeen: true, lastActivity: at,
        cacheAt: at, cacheOwn: { agentState: 'idle', agentUpdated: at },
      },
    ];
    const winMan = {
      hasTaskbarControl: () => true,
      getVisibleWindowIds: () => [10, 11],
      getWindowById: (id) => (id === 10 || id === 11 ? { path: WEZ, processId: 40 + id, getTitle: () => `t${id}` } : null),
      claudeWtWindowAgents: () => [
        { id: 10, sessionId: 's1', agentState: 'idle', agentSeen: true, agentUpdated: at },
        { id: 11, sessionId: 's2', agentState: 'idle', agentSeen: true, agentUpdated: at },
      ],
      setTaskbarProgress: () => {},
      flashWindow: () => {},
      claudeWtSessions: () => ({ ok: true, sessions }),
      getActiveWindowId: () => 0,
    };
    const service = startService({
      winMan, wakesFile: null, autoExtendFile: path.join(profile, 'auto-extend.json'),
      config: { httpPort: 0, streamdock: { enabled: true, slots: 2 } }, log: () => {}, env: {},
    });
    try {
      const base = `http://127.0.0.1:${service.httpPort()}/claude-wt`;
      const blockOf = (html, title) => {
        const idx = html.indexOf(`>${title}</div>`);
        return html.slice(html.lastIndexOf('<div class="s ', idx), idx);
      };
      const firstDash = await (await fetch(`${base}/dashboard`)).text();
      expect(blockOf(firstDash, 'alpha')).toContain('class="s cache"');
      expect(blockOf(firstDash, 'beta')).toContain('class="s cache"');

      const firstSlotsRes = await fetch(`${base}/slots`);
      const firstSlots = await firstSlotsRes.json();
      expect(firstSlots.slots[0].svg).toContain('#c62828');
      expect(firstSlots.slots[1].svg).toContain('#c62828');

      const held = fetch(`${base}/slots?wait=8000`, { headers: { 'If-None-Match': `"${firstSlots.version}"` } });
      await new Promise((resolve) => setTimeout(resolve, 50));

      const startedAt = Date.now();
      const postRes = await fetch(`${base}/cache-warn`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ from: 'test', warnMin: 0, sessions: [], autoExtend: ['s1'] }),
      });
      expect(postRes.status).toBe(200);

      const changed = await held;
      expect(changed.status).toBe(200);
      expect(Date.now() - startedAt).toBeLessThan(1000);
      const updatedSlots = await changed.json();
      expect(updatedSlots.slots.find((s) => s.svg.includes('alpha')).svg).not.toContain('#c62828');
      expect(updatedSlots.slots.find((s) => s.svg.includes('beta')).svg).toContain('#c62828');

      const updatedDash = await (await fetch(`${base}/dashboard`)).text();
      expect(blockOf(updatedDash, 'alpha')).not.toContain('class="s cache"');
      expect(blockOf(updatedDash, 'beta')).toContain('class="s cache"');
    } finally {
      await service.stop();
    }
  });
});
