import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { startNetReads, netReads, runSync, runAsync, keepMsFor } from './net-reads.js';

const KEEP = 60_000;
const logs = [];
let running = [];

function start(over = {}) {
  const net = startNetReads({ log: (msg, level = 'info') => logs.push(`${level}: ${msg}`), keepMs: KEEP, ...over });
  running.push(net);
  return net;
}

/**
 * Источник, у которого фоновые чтения завершает тест (`reads`), пока не
 * включён `auto`. `hits` — что правила получили как прежнюю запись.
 */
function source(value) {
  const s = { value, sync: 0, reads: [], hits: [], auto: false };
  s.rules = function* rules(hit) {
    s.hits.push(hit);
    return yield {
      sync: () => {
        s.sync += 1;
        return s.value;
      },
      async: () => new Promise((resolve, reject) => {
        s.reads.push({ resolve, reject });
        if (s.auto) resolve(s.value);
      }),
    };
  };
  return s;
}

const flush = () => vi.advanceTimersByTimeAsync(0);
const pass = (n = 1) => vi.advanceTimersByTimeAsync(n * 1000);
const get = (key, s) => netReads().get(key, s.rules);

beforeEach(() => {
  vi.useFakeTimers();
  logs.length = 0;
});

afterEach(() => {
  running.forEach((net) => net.stop());
  running = [];
  vi.useRealTimers();
});

describe('исполнители правил', () => {
  // Правила одни на оба исполнителя: ошибка операции приходит в их try/catch.
  function* rules(op) {
    try {
      return ['ok', yield op];
    } catch (e) {
      return ['ошибка', e.message];
    }
  }

  it('значение и ошибка операции доходят до правил одинаково', async () => {
    const ok = { sync: () => 1, async: async () => 1 };
    const bad = { sync: () => { throw new Error('нет'); }, async: async () => { throw new Error('нет'); } };
    expect(runSync(rules(ok))).toEqual(['ok', 1]);
    expect(await runAsync(rules(ok))).toEqual(['ok', 1]);
    expect(runSync(rules(bad))).toEqual(['ошибка', 'нет']);
    expect(await runAsync(rules(bad))).toEqual(['ошибка', 'нет']);
  });
});

describe('включение', () => {
  it('без запуска фона хранилища нет, после stop() его снова нет', () => {
    expect(netReads()).toBe(null);
    const net = start();
    expect(netReads()).not.toBe(null);
    net.stop();
    expect(netReads()).toBe(null);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('stop() прежнего запуска не выключает новый', () => {
    const first = start();
    const second = start();
    const now = netReads();
    first.stop();
    expect(netReads()).toBe(now);
    second.stop();
    expect(netReads()).toBe(null);
  });

  it('таймер не держит процесс', () => {
    const timer = { unref: vi.fn() };
    const clearIntervalFn = vi.fn();
    start({ setIntervalFn: () => timer, clearIntervalFn }).stop();
    expect(timer.unref).toHaveBeenCalledOnce();
    expect(clearIntervalFn).toHaveBeenCalledWith(timer);
  });

  it('чтение, законченное после stop(), ничего не меняет и не ставит новых', async () => {
    const net = start({ limit: 1 });
    const [a, b] = [source('a'), source('b')];
    get('a', a);
    get('b', b);
    await pass();
    net.stop();
    a.reads[0].resolve('новое');
    await flush();
    expect(b.reads).toHaveLength(0);
  });
});

describe('память и фон', () => {
  it('первое чтение синхронное, дальше — память, которую раз в секунду обновляет фон', async () => {
    start();
    const s = source('старое');
    s.auto = true;
    expect(get('k', s)).toBe('старое');
    s.value = 'новое';
    expect(get('k', s)).toBe('старое');
    await pass();
    expect(get('k', s)).toBe('новое');
    expect(s.sync).toBe(1);
    expect(s.reads).toHaveLength(1);
    expect(s.hits).toEqual([null, 'старое']);
  });

  it('«файла нет» — тоже значение: второй раз синхронно не читается', async () => {
    start();
    const s = source(null);
    s.auto = true;
    for (let i = 0; i < 5; i += 1) {
      expect(get('k', s)).toBe(null);
      await pass();
    }
    expect(s.sync).toBe(1);
  });

  it('чужие запросы запись не вытесняют', async () => {
    start();
    const [a, b] = [source('a'), source('b')];
    a.auto = true;
    b.auto = true;
    get('a', a);
    for (let i = 0; i < 3; i += 1) {
      get('b', b);
      await pass();
    }
    expect(get('a', a)).toBe('a');
    expect([a.sync, b.sync]).toEqual([1, 1]);
  });

  it('данные, о которых давно не спрашивали, не читаются и забываются', async () => {
    start();
    const s = source('x');
    s.auto = true;
    get('k', s);
    await pass(KEEP / 1000);
    expect(s.reads).toHaveLength(KEEP / 1000);
    await pass(30);
    expect(s.reads).toHaveLength(KEEP / 1000);
    get('k', s);
    expect(s.sync).toBe(2);
  });

  it('спрос раз в 15 с держит запись сколько угодно, и все чтения фоновые', async () => {
    start();
    const s = source('x');
    s.auto = true;
    for (let i = 0; i < 20; i += 1) {
      get('k', s);
      await pass(15);
    }
    expect(s.sync).toBe(1);
  });

  it('никто ничего не спросил — чтений нет', async () => {
    start();
    const s = source('x');
    await pass(100);
    expect(s.hits).toEqual([]);
  });
});

describe('свой период у ключа', () => {
  const every = (key, s, ms) => netReads().get(key, s.rules, ms);

  it('за минуту: раз в секунду, раз в 3 с и раз в 5 с', async () => {
    start();
    const keys = [['state', 1000], ['meta', 3000], ['dir', 5000]].map(([key, ms]) => [key, ms, source(key)]);
    for (const [key, ms, s] of keys) {
      s.auto = true;
      every(key, s, ms);
    }
    for (let i = 0; i < 60; i += 1) {
      for (const [key, ms, s] of keys) every(key, s, ms);
      await pass();
    }
    expect(keys.map(([, , s]) => s.reads.length)).toEqual([60, 20, 12]);
    expect(keys.map(([, , s]) => s.sync)).toEqual([1, 1, 1]);
  });

  it('дрожание таймера не сдвигает чтение на лишний проход', async () => {
    let tick;
    let time = 0;
    start({ now: () => time, setIntervalFn: (fn) => { tick = fn; }, clearIntervalFn: () => {} });
    const s = source('x');
    s.auto = true;
    every('meta', s, 3000);
    for (let i = 0; i < 30; i += 1) {
      time += i % 2 ? 1015 : 984;
      tick();
      await flush();
    }
    expect(s.reads).toHaveLength(10);
  });

  it('запас к сроку считается от периода ключа, а первое чтение идёт без запаса', async () => {
    start();
    const aheads = {};
    const rules = (key) => function* run(hit, nowMs, aheadMs) {
      (aheads[key] ??= []).push(aheadMs);
      return yield { sync: () => 1, async: async () => 1 };
    };
    netReads().get('state', rules('state'));
    netReads().get('meta', rules('meta'), 3000);
    await pass(3);
    expect(aheads).toEqual({ state: [0, 1500, 1500, 1500], meta: [0, 4500] });
  });

  it('пришедший срок не теряется, пока занята очередь', async () => {
    start({ limit: 1 });
    const [slow, meta] = [source('a'), source('b')];
    meta.auto = true;
    get('slow', slow);
    every('meta', meta, 3000);
    await pass(8);
    expect(meta.reads).toHaveLength(0);
    slow.reads[0].resolve('a');
    await flush();
    await pass();
    slow.reads.at(-1).resolve('a');
    await flush();
    expect(meta.reads).toHaveLength(1);
  });
});

describe('порядок чтений', () => {
  it('чтение, начатое до fresh и законченное после, его не заменяет', async () => {
    start();
    const s = source('старый вопрос');
    get('k', s);
    await pass();
    netReads().put('k', s.rules, 'fresh');
    s.reads[0].resolve('старый вопрос');
    await flush();
    expect(get('k', s)).toBe('fresh');

    // Начатое после fresh — обычное обновление.
    await pass();
    s.reads[1].resolve('ещё новее');
    await flush();
    expect(get('k', s)).toBe('ещё новее');
  });

  it('fresh до первого запроса заводит запись: потом она обновляется фоном', async () => {
    start();
    const s = source('новое');
    s.auto = true;
    netReads().put('k', s.rules, 'fresh');
    expect(get('k', s)).toBe('fresh');
    await pass();
    expect(get('k', s)).toBe('новое');
    expect(s.sync).toBe(0);
  });

  it('после неудачного fresh начатое раньше чтение отброшено, а следующее идёт без прежней записи', async () => {
    start();
    const s = source('прежнее');
    get('k', s);
    await pass();
    netReads().distrust('k');
    s.reads[0].resolve('начато раньше');
    await flush();
    expect(get('k', s)).toBe('прежнее');

    await pass();
    expect(s.hits.at(-1)).toBe(null);
    s.reads[1].resolve('перечитано');
    await flush();
    expect(get('k', s)).toBe('перечитано');
    await pass();
    expect(s.hits.at(-1)).toBe('перечитано');
    expect(s.sync).toBe(1);
  });

  it('недоверие к неизвестной записи ничего не ломает', () => {
    start();
    expect(() => netReads().distrust('нет такой')).not.toThrow();
  });
});

describe('зависшее чтение', () => {
  it('не начинается второй раз, не мешает остальным, отдаётся последнее; в логе одна строка', async () => {
    start();
    const [hung, live] = [source('последнее'), source('1')];
    live.auto = true;
    get('hung', hung);
    get('live', live);
    for (let i = 0; i < 30; i += 1) {
      await pass();
      expect(get('hung', hung)).toBe('последнее');
      live.value = `${i}`;
    }
    await pass();
    expect(get('live', live)).toBe('29');
    expect(live.reads.length).toBeGreaterThanOrEqual(30);
    expect(hung.reads).toHaveLength(1);
    expect(hung.sync).toBe(1);
    expect(logs.filter((l) => l.includes('hung'))).toHaveLength(1);

    // Отпустило — чтения идут дальше, новое зависание — новая строка.
    hung.reads[0].resolve('ожило');
    await flush();
    expect(get('hung', hung)).toBe('ожило');
    await pass(20);
    expect(hung.reads).toHaveLength(2);
    expect(logs.filter((l) => l.includes('hung'))).toHaveLength(2);
  });

  it('не забывается, пока не закончено: иначе следующий запрос повис бы синхронно', async () => {
    start();
    const s = source('последнее');
    get('k', s);
    await pass((KEEP / 1000) * 3);
    expect(get('k', s)).toBe('последнее');
    expect(s.sync).toBe(1);
  });

  it('одновременных чтений не больше трёх, считая зависшие и разовые', async () => {
    start();
    const all = Array.from({ length: 6 }, (_, i) => source(`${i}`));
    all.forEach((s, i) => get(`k${i}`, s));
    const once = vi.fn(() => new Promise(() => {}));
    await pass();
    netReads().once('разовое', once);
    await pass(20);
    const started = () => all.reduce((n, s) => n + s.reads.length, 0);
    expect(started()).toBe(3);
    expect(once).not.toHaveBeenCalled();

    // Место освободилось — идёт следующее из очереди, а не новый проход.
    all[0].reads[0].resolve('0');
    await flush();
    expect(all[3].reads).toHaveLength(1);
    expect(started()).toBe(4);
    all[1].reads[0].resolve('1');
    all[2].reads[0].resolve('2');
    await flush();
    expect(started()).toBe(6);
    all[3].reads[0].resolve('3');
    await flush();
    expect(once).toHaveBeenCalledOnce();
  });

  it('пока прошлый проход не разобран, новый не начинается', async () => {
    start({ limit: 1 });
    const [slow, quick] = [source('a'), source('b')];
    quick.auto = true;
    get('slow', slow);
    get('quick', quick);
    await pass(3);
    expect([slow.reads.length, quick.reads.length]).toEqual([1, 0]);
    slow.reads[0].resolve('a');
    await flush();
    expect([slow.reads.length, quick.reads.length]).toEqual([1, 1]);
  });

  it('вставшее в очередь и забытое за это время не читается', async () => {
    start({ limit: 1 });
    const [hung, queued] = [source('a'), source('b')];
    get('hung', hung);
    get('queued', queued);
    await pass((KEEP / 1000) * 2);
    hung.reads[0].resolve('a');
    await flush();
    expect(queued.reads).toHaveLength(0);
  });
});

describe('ошибки фона', () => {
  it('не роняют процесс, оставляют прежнее значение, в логе по строке на ошибку', async () => {
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);
    try {
      start();
      const s = source('прежнее');
      get('k', s);
      for (let i = 0; i < 3; i += 1) {
        await pass();
        s.reads[i].reject(new Error('EIO'));
        await flush();
      }
      expect(get('k', s)).toBe('прежнее');
      expect(logs.filter((l) => l.includes('EIO'))).toHaveLength(1);

      await pass();
      s.reads[3].resolve('ожило');
      await flush();
      expect(get('k', s)).toBe('ожило');

      vi.useRealTimers();
      await new Promise((resolve) => { setImmediate(resolve); });
      expect(unhandled).not.toHaveBeenCalled();
    } finally {
      process.off('unhandledRejection', unhandled);
    }
  });

  it('разовое чтение отдаёт значение или ошибку и освобождает место', async () => {
    start({ limit: 1 });
    await expect(netReads().once('раз', async () => 'текст')).resolves.toBe('текст');
    await expect(netReads().once('два', async () => { throw new Error('EIO'); })).rejects.toThrow('EIO');
    await expect(netReads().once('три', () => { throw new Error('сразу'); })).rejects.toThrow('сразу');
    await expect(netReads().once('четыре', async () => 'дошло')).resolves.toBe('дошло');
  });
});

describe('keepMsFor', () => {
  it('не меньше минуты и втрое больше самого редкого потребителя из конфига', () => {
    expect(keepMsFor({})).toBe(60_000);
    expect(keepMsFor({ homeassistant: { interval: 15 }, streamdock: { interval: 3 } })).toBe(60_000);
    expect(keepMsFor({ homeassistant: { interval: 300 } })).toBe(900_000);
    expect(keepMsFor({ streamdock: { interval: 120 } })).toBe(360_000);
    expect(keepMsFor({ homeassistant: { interval: 'часто' }, streamdock: { interval: -5 } })).toBe(60_000);
    expect(keepMsFor(undefined)).toBe(60_000);
  });
});
