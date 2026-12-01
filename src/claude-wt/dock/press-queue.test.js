import { describe, it, expect, vi } from 'vitest';
import { createPressQueue } from './press-queue.js';

// Терминала здесь нет: `run` — управляемые промисы, `defer` складывает запуск в массив.
// Все цели и версии придуманы.
const deferred = () => {
  const d = {};
  d.promise = new Promise((resolve) => { d.resolve = resolve; });
  return d;
};
// Даёт отработать всем уже поставленным в очередь микрозадачам.
const flush = () => new Promise((resolve) => setImmediate(resolve));

function setup(opts = {}) {
  const ticks = [];
  const calls = [];
  const gates = [];
  const run = vi.fn((target) => {
    calls.push(target);
    const gate = deferred();
    gates.push(gate);
    return gate.promise;
  });
  const onFail = vi.fn();
  const queue = createPressQueue({
    run,
    onFail: (...args) => onFail(...args),
    defer: (fn) => { ticks.push(fn); },
    ...opts,
  });
  return {
    queue, run, onFail, calls, gates, ticks,
    start: () => ticks.shift()(),
    // Заканчивает печать n-го запуска и ждёт, пока очередь пойдёт дальше.
    finish: async (n, outcome) => { gates[n].resolve(outcome); await flush(); },
  };
}

const SENT = { result: 'sent' };

describe('createPressQueue', () => {
  it('add не запускает печать сам', async () => {
    const t = setup();
    const a = { id: 'a' };
    t.queue.add('v1', a);
    expect(t.run).not.toHaveBeenCalled();
    expect(t.queue.last()).toBe(a);
    expect(t.ticks).toHaveLength(1);
    t.start();
    expect(t.run).toHaveBeenCalledTimes(1);
    expect(t.run).toHaveBeenCalledWith(a);
  });

  it('печатает по одному и по порядку', async () => {
    const t = setup();
    const [a, b, c] = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];
    t.queue.add('v1', a);
    t.queue.add('v2', b);
    t.queue.add('v3', c);
    expect(t.ticks).toHaveLength(1);
    t.start();
    await flush();
    expect(t.calls).toEqual([a]);
    expect(t.queue.last()).toBe(c);
    await t.finish(0, SENT);
    expect(t.calls).toEqual([a, b]);
    await t.finish(1, SENT);
    expect(t.calls).toEqual([a, b, c]);
    expect(t.queue.last()).toBe(c);
    await t.finish(2, SENT);
    expect(t.queue.last()).toBeNull();
    expect(await t.queue.result('v1')).toEqual(SENT);
    expect(await t.queue.result('v3')).toEqual(SENT);
  });

  describe.each([
    ['refused', 'не прошла проверка'],
    ['unclear', 'неясно, ушёл ли текст'],
  ])('отказ с результатом %s', (kind, reason) => {
    it.each([0, 1, 2])('сорвалось нажатие с индексом %i', async (index) => {
      const t = setup();
      const targets = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];
      targets.forEach((target, i) => t.queue.add(`v${i + 1}`, target));
      const seen = [];
      for (let i = 0; i < 3; i += 1) {
        t.queue.result(`v${i + 1}`).then((outcome) => seen.push([`v${i + 1}`, outcome]));
      }
      let lastInFail;
      let seenInFail;
      t.onFail.mockImplementation(() => {
        lastInFail = t.queue.last();
        seenInFail = seen.length;
      });
      t.start();
      await flush();
      for (let i = 0; i < index; i += 1) await t.finish(i, SENT);
      await t.finish(index, { result: kind, reason });

      expect(t.onFail).toHaveBeenCalledTimes(1);
      expect(lastInFail).toBeNull();
      expect(seenInFail).toBe(index);
      expect(t.run).toHaveBeenCalledTimes(index + 1);
      for (let i = 0; i < 3; i += 1) {
        const expected = (() => {
          if (i < index) return SENT;
          if (i === index) return { result: kind, reason };
          return { result: 'dropped' };
        })();
        expect(await t.queue.result(`v${i + 1}`)).toEqual(expected);
      }
      expect(seen.map(([v]) => v)).toEqual(['v1', 'v2', 'v3']);
      expect(t.queue.last()).toBeNull();
    });
  });

  it('run бросил исключение: неясный результат, очередь живёт дальше', async () => {
    const t = setup();
    t.run.mockImplementationOnce(() => Promise.reject(new Error('секретная подробность')));
    t.queue.add('v1', { id: 'a' });
    t.queue.add('v2', { id: 'b' });
    t.start();
    await flush();
    const outcome = await t.queue.result('v1');
    expect(outcome).toEqual({ result: 'unclear', reason: 'печать сорвалась: посмотрите на поле ввода' });
    expect(JSON.stringify(outcome)).not.toContain('секретная');
    expect(await t.queue.result('v2')).toEqual({ result: 'dropped' });
    expect(t.onFail).toHaveBeenCalledTimes(1);

    const c = { id: 'c' };
    t.queue.add('v3', c);
    t.start();
    await flush();
    expect(t.run).toHaveBeenLastCalledWith(c);
    await t.finish(0, SENT);
    expect(await t.queue.result('v3')).toEqual(SENT);
  });

  it('run бросил исключение синхронно: так же неясный результат', async () => {
    const t = setup();
    t.run.mockImplementationOnce(() => { throw new Error('синхронно'); });
    t.queue.add('v1', { id: 'a' });
    t.start();
    await flush();
    expect(await t.queue.result('v1')).toMatchObject({ result: 'unclear' });
    expect(t.onFail).toHaveBeenCalledTimes(1);
  });

  it('onFail бросил исключение: результаты выданы, следующий add печатается', async () => {
    const t = setup();
    t.onFail.mockImplementation(() => { throw new Error('сломался откат'); });
    t.queue.add('v1', { id: 'a' });
    t.queue.add('v2', { id: 'b' });
    t.start();
    await flush();
    await t.finish(0, { result: 'refused', reason: 'нет поля' });
    expect(await t.queue.result('v1')).toEqual({ result: 'refused', reason: 'нет поля' });
    expect(await t.queue.result('v2')).toEqual({ result: 'dropped' });

    const c = { id: 'c' };
    t.queue.add('v3', c);
    t.start();
    await flush();
    expect(t.run).toHaveBeenLastCalledWith(c);
    await t.finish(1, SENT);
    expect(await t.queue.result('v3')).toEqual(SENT);
  });

  it('нажатие в момент окончания прошлого печатается', async () => {
    const t = setup();
    const b = { id: 'b' };
    t.queue.add('v1', { id: 'a' });
    t.queue.result('v1').then(() => {
      // Прошлое нажатие уже закончилось, очередь пуста — но новое не должно застрять.
      t.queue.add('v2', b);
    });
    t.start();
    await flush();
    await t.finish(0, SENT);
    // Если очередь забыла, что опустела, запуск не поставлен, и тут пусто.
    while (t.ticks.length > 0) t.start();
    await flush();
    expect(t.calls).toHaveLength(2);
    expect(t.run).toHaveBeenLastCalledWith(b);
    await t.finish(1, SENT);
    expect(await t.queue.result('v2')).toEqual(SENT);
    expect(t.queue.last()).toBeNull();
  });

  it('нажатие в момент отказа прошлого тоже печатается', async () => {
    const t = setup();
    const b = { id: 'b' };
    t.queue.add('v1', { id: 'a' });
    t.queue.result('v1').then(() => t.queue.add('v2', b));
    t.start();
    await flush();
    await t.finish(0, { result: 'refused', reason: 'нет' });
    while (t.ticks.length > 0) t.start();
    await flush();
    expect(t.run).toHaveBeenLastCalledWith(b);
    await t.finish(1, SENT);
    expect(await t.queue.result('v2')).toEqual(SENT);
  });

  it('результат до конца, после него и дважды — один и тот же', async () => {
    const t = setup();
    t.queue.add('v1', { id: 'a' });
    t.start();
    const early = t.queue.result('v1');
    const parallel = t.queue.result('v1');
    let resolved = false;
    early.then(() => { resolved = true; });
    await flush();
    expect(resolved).toBe(false);
    const outcome = { result: 'refused', reason: 'нет поля' };
    await t.finish(0, outcome);
    const late = t.queue.result('v1');
    const values = await Promise.all([early, parallel, late, t.queue.result('v1')]);
    values.forEach((value) => expect(value).toEqual(outcome));
    expect(t.queue.result('нет')).toBeNull();
  });

  it('помнит 20 законченных', async () => {
    const t = setup();
    for (let i = 1; i <= 21; i += 1) {
      t.queue.add(`v${i}`, { id: i });
      t.start();
      await flush();
      await t.finish(i - 1, SENT);
    }
    expect(t.queue.result('v1')).toBeNull();
    expect(await t.queue.result('v2')).toEqual(SENT);
    expect(await t.queue.result('v21')).toEqual(SENT);
  });

  it('незаконченные не забывает, а dropped считает законченными', async () => {
    const t = setup({ keep: 1 });
    t.queue.add('v1', { id: 'a' });
    t.queue.add('v2', { id: 'b' });
    t.queue.add('v3', { id: 'c' });
    t.start();
    await flush();
    expect(t.queue.result('v1')).not.toBeNull();
    expect(t.queue.result('v2')).not.toBeNull();
    expect(t.queue.result('v3')).not.toBeNull();
    await t.finish(0, SENT);
    // v1 закончено и единственное в памяти, v2 печатается, v3 ждёт.
    expect(await t.queue.result('v1')).toEqual(SENT);
    expect(t.queue.result('v2')).not.toBeNull();
    expect(t.queue.result('v3')).not.toBeNull();
    await t.finish(1, { result: 'refused', reason: 'нет' });
    // v2 и v3 (dropped) закончены, помнится последнее: v1 и v2 забыты.
    expect(t.queue.result('v1')).toBeNull();
    expect(t.queue.result('v2')).toBeNull();
    expect(await t.queue.result('v3')).toEqual({ result: 'dropped' });
  });
});
