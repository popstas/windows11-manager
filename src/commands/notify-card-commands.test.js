import { describe, it, expect, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import {
  parseNotifyCard, createNotifyCardView, sessionClosed,
} from './notify-card-commands.js';
import { createNotifyCards } from '../claude-wt/notify-cards.js';
import { buildCommandMap } from './build.js';
import { createRouter } from './router.js';
import { startHttpServer } from '../http-server.js';
import { HTTP_ONLY_COMMANDS } from '../mqtt/service.js';

const body = (over = {}) => ({ id: 's1', who: 'w11m', type: 'alert', text: 'Нужен nb на 1 мин', ttlMs: 60_000, ...over });

describe('parseNotifyCard', () => {
  it('тело по контракту', () => {
    expect(parseNotifyCard(body())).toEqual({ id: 's1', card: body() });
    expect(parseNotifyCard({ id: 's1', clear: true })).toEqual({ id: 's1', clear: true });
  });

  it('без ttlMs — 30 минут', () => {
    expect(parseNotifyCard(body({ ttlMs: undefined })).card.ttlMs).toBe(1_800_000);
  });

  it('переводы строк и управляющие знаки — в пробел, и в тексте, и в who', () => {
    const { card } = parseNotifyCard(body({ text: ' a\r\nb\u2028c\u0000d\n', who: 'x\ny' }));
    expect(card.text).toBe('a b c d');
    expect(card.who).toBe('x y');
  });

  it.each([
    ['не объект', null],
    ['без id', body({ id: undefined })],
    ['id с пробелом', body({ id: 'a b' })],
    ['неизвестный тип', body({ type: 'info' })],
    ['пустой текст', body({ text: ' \n ' })],
    ['41 знак', body({ text: 'ж'.repeat(41) })],
    ['who не строка', body({ who: 1 })],
    ['ttl 0', body({ ttlMs: 0 })],
    ['ttl больше суток', body({ ttlMs: 86_400_001 })],
    ['ttl дробный', body({ ttlMs: 1500.5 })],
    ['ttl строкой', body({ ttlMs: '30s' })],
  ])('отказ: %s', (_name, value) => {
    expect(parseNotifyCard(value).error).toBeTruthy();
  });

  it('40 знаков эмодзи — по знакам, а не по UTF-16', () => {
    expect(parseNotifyCard(body({ text: '🔥'.repeat(40) })).error).toBeUndefined();
  });
});

describe('sessionClosed', () => {
  it('закрыта при live === false, открыта при true; нет строки и сбой чтения — не знаем', () => {
    const rows = { dead: { live: false }, alive: { live: true }, unknown: {} };
    const isClosed = sessionClosed({
      claudeWtDumpSession: (id) => {
        if (id === 'boom') throw new Error('EBUSY');
        return rows[id] ?? null;
      },
    });
    expect(['dead', 'alive', 'unknown', 'missing', 'boom'].map(isClosed)).toEqual([true, false, undefined, undefined, undefined]);
  });

  it('список сессий не прочитан — карточка остаётся', () => {
    const cards = createNotifyCards({ isClosed: sessionClosed({ claudeWtDumpSession: () => { throw new Error('EBUSY'); } }) });
    cards.put(body());
    expect(cards.current().card.id).toBe('s1');
  });
});

describe('http /claude-wt/notify-card*', () => {
  let server;
  afterEach(() => server?.close());

  async function start(view = {}) {
    const cards = createNotifyCards();
    const notifyCard = createNotifyCardView({ cards, getCfg: () => ({}), log: () => {}, ...view });
    const router = createRouter(buildCommandMap({
      winMan: {}, config: {}, log: () => {}, notify: () => {}, haExport: {}, notifyCards: cards,
    }));
    server = startHttpServer({ router, port: 0, log: () => {}, notifyCard });
    await new Promise((resolve) => server.once('listening', resolve));
    const url = `http://127.0.0.1:${server.address().port}/claude-wt/notify-card`;
    return {
      post: (value) => fetch(url, { method: 'POST', body: JSON.stringify(value) }),
      get: (path) => fetch(`${url}/${path}`),
      press: () => fetch(`${url}/press`, { method: 'POST' }),
    };
  }

  it('карточка, замена, снятие: ответ {ok, shown, count}', async () => {
    const api = await start();
    expect(await (await api.post(body())).json()).toEqual({ ok: true, shown: true, count: 1 });
    expect(await (await api.post(body({ id: 's2', type: 'success' }))).json())
      .toEqual({ ok: true, shown: false, count: 2 });
    expect(await (await api.post({ id: 's1', clear: true })).json()).toEqual({ ok: true, shown: false, count: 1 });
  });

  it('отказ — 400 с error, тело больше 4 КиБ — 413', async () => {
    const api = await start();
    const res = await api.post(body({ text: 'ж'.repeat(41) }));
    expect(res.status).toBe(400);
    expect((await res.json()).error).toMatch(/1-40/);
    expect((await api.post(body({ pad: 'x'.repeat(5000) }))).status).toBe(413);
  });

  it('desktop: ровно восемь строк UTF-8, `&` и `<` как есть', async () => {
    const api = await start();
    const empty = await api.get('desktop');
    expect(empty.headers.get('content-type')).toBe('text/plain; charset=utf-8');
    expect((await empty.text()).split('\n')).toEqual(['none', '20,20,22', '', '13', '', '', '', '']);

    await api.post(body({ id: 's0', type: 'busy' }));
    await api.post(body({ who: 'a&<b>', text: 'Нужен nb & <1>\nмин' }));
    const lines = (await (await api.get('desktop')).text()).split('\n');
    expect(lines).toHaveLength(8);
    expect(lines.slice(0, 3)).toEqual(['alert', '198,40,40', 'a&<b>']);
    expect(lines.slice(4, 7).join(' ').trim()).toBe('Нужен nb & <1> мин');
    expect(lines[7]).toBe('+1');
  });

  it.each([
    'Нужен ноутбук на две минуты, отойди пока',
    'Перезапускаю приложение, не переключайся',
  ])('фраза в 40 знаков видна целиком на клавише и в скине: %s', async (text) => {
    expect([...text]).toHaveLength(40);
    const api = await start();
    expect((await api.post(body({ text }))).status).toBe(200);
    const svg = await (await api.get('key')).text();
    const drawn = [...svg.matchAll(/>([^<]*)<\/text>/g)].map((m) => m[1]).slice(1);
    const skin = (await (await api.get('desktop')).text()).split('\n').slice(4, 7).filter(Boolean);
    for (const lines of [drawn, skin]) expect(lines.join(' ')).toBe(text);
  });

  it('key: карточка — SVG без кеша; нажатие без тела снимает, повтор в ту же секунду — нет', async () => {
    let time = 0;
    const api = await start({ now: () => time });
    await api.post(body({ id: 's1' }));
    await api.post(body({ id: 's2' }));
    const key = await api.get('key');
    expect(key.headers.get('content-type')).toBe('image/svg+xml; charset=utf-8');
    expect(key.headers.get('cache-control')).toBe('no-store');
    expect(await key.text()).toContain('fill="#c62828"');

    const count = async () => (await (await api.post({ id: 'none', clear: true })).json()).count;
    time = 5000;
    expect((await api.press()).status).toBe(200);
    expect((await api.press()).status).toBe(200);
    expect(await count()).toBe(1);
    time = 6000;
    await api.press();
    expect(await count()).toBe(0);
    expect((await api.press()).status).toBe(200);
  });
});

describe('картинка клавиши без карточек', () => {
  const URL_A = 'https://example.test/usage.png';
  const png = (text) => new Response(text, { headers: { 'content-type': 'image/png' } });

  function make(fetchImpl, cfg = { notifyCard: { idleImage: URL_A } }) {
    let time = 0;
    const logged = [];
    const view = createNotifyCardView({
      cards: createNotifyCards(), getCfg: () => cfg, log: (m) => logged.push(m), fetchImpl, now: () => time,
    });
    return { view, logged, tick: (ms) => { time += ms; } };
  }

  it('не настроена — пустая клавиша', async () => {
    const fetchImpl = vi.fn();
    const { view } = make(fetchImpl, {});
    expect((await view.key()).body).toContain('#141416');
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('качается не чаще раза в минуту; при сбое — прошлая, в журнале одна строка', async () => {
    const fetchImpl = vi.fn(async () => png('v1'));
    const { view, logged, tick } = make(fetchImpl);
    expect(String((await view.key()).body)).toBe('v1');
    tick(59_000);
    await view.key();
    expect(fetchImpl).toHaveBeenCalledTimes(1);

    fetchImpl.mockImplementation(async () => { throw new Error('ENOTFOUND'); });
    for (let i = 0; i < 2; i += 1) {
      tick(60_000);
      expect(String((await view.key()).body)).toBe('v1');
    }
    expect(fetchImpl).toHaveBeenCalledTimes(3);
    expect(logged).toHaveLength(1);
  });

  it.each([
    ['502', async () => new Response('bad', { status: 502 })],
    ['не картинка', async () => new Response('<html>', { headers: { 'content-type': 'text/html' } })],
    ['отказ сети', async () => { throw new Error('ECONNREFUSED'); }],
  ])('прошлой нет (%s) — пустая клавиша, а не ошибка', async (_name, fetchImpl) => {
    expect((await make(fetchImpl).view.key()).body).toContain('#141416');
  });

  it('карточка, пришедшая во время скачивания, показывается сразу', async () => {
    const cards = createNotifyCards();
    const fetchImpl = async () => {
      cards.put(body());
      return png('v1');
    };
    const view = createNotifyCardView({
      cards, getCfg: () => ({ notifyCard: { idleImage: URL_A } }), log: () => {}, fetchImpl,
    });
    expect((await view.key()).body).toContain('fill="#c62828"');
  });

  it('скачивание ограничено по времени', async () => {
    const fetchImpl = vi.fn(async (_url, opts) => {
      expect(opts.signal).toBeInstanceOf(AbortSignal);
      return png('v1');
    });
    await make(fetchImpl).view.key();
    expect(fetchImpl).toHaveBeenCalled();
  });
});

describe('скин Rainmeter и транспорт', () => {
  const ini = fs.readFileSync(new URL('../../rainmeter/NotifyCard/NotifyCard.ini', import.meta.url), 'utf8');

  it('ASCII, опрос раз в 5 с, UTF-8', () => {
    expect([...ini].every((ch) => ch.charCodeAt(0) < 128)).toBe(true);
    for (const line of ['Update=1000', 'UpdateRate=5', 'CodePage=65001', 'ForceReload=1', 'DefaultAlwaysOnTop=0',
      'URL=http://127.0.0.1:9722/claude-wt/notify-card/desktop']) expect(ini).toContain(`\n${line}\n`);
  });

  it('RegExp скина разбирает восемь строк, пустые тоже', () => {
    // PCRE-флаг U (нежадность) в JS записывается как `*?`.
    const source = /^RegExp="\(\?siU\)(.*)"$/m.exec(ini)[1].replaceAll('(.*)', '(.*?)');
    const view = createNotifyCardView({ cards: createNotifyCards(), getCfg: () => ({}), log: () => {} });
    const match = new RegExp(source, 's').exec(view.desktop());
    expect(match.slice(1)).toEqual(view.desktop().split('\n'));
  });

  it('по MQTT карточка не принимается', () => {
    expect(HTTP_ONLY_COMMANDS.has('claude-notify-card')).toBe(true);
  });
});
