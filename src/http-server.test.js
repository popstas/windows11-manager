import { describe, it, expect } from 'vitest';
import net from 'node:net';
import { startHttpServer, routeToCommand } from './http-server.js';
import { DROPPED } from './commands/press-throttle.js';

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
