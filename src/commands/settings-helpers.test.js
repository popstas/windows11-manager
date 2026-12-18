import { describe, it, expect, vi, afterEach } from 'vitest';
import { matchesQuery, createAutosaver, normalizeLines, sameJson } from '../../tauri-app/src/settings-helpers.js';

// Чистая логика окна настроек трея (tauri-app/src/settings.js): поиск по
// полям и автосохранение. DOM здесь нет — только то, что от него не зависит.

describe('matchesQuery', () => {
  it('пустой запрос совпадает со всем', () => expect(matchesQuery(['x'], '  ')).toBe(true));
  it('ключ конфига по куску, без регистра', () =>
    expect(matchesQuery(['Red cards (min)', 'claudeWt.cacheRedMin'], 'CACHE')).toBe(true));
  it('нет совпадения', () => expect(matchesQuery(['MQTT Host', 'mqtt_host'], 'icon')).toBe(false));
  it('пробелы по краям запроса не мешают', () => expect(matchesQuery(['MQTT Host'], ' host ')).toBe(true));
});

/** save, который держится незавершённым, пока тест сам его не отпустит. */
function heldSave() {
  const pending = [];
  let running = 0;
  let maxRunning = 0;
  const save = vi.fn(() => {
    running += 1;
    maxRunning = Math.max(maxRunning, running);
    return new Promise((resolve, reject) => {
      pending.push({
        resolve: () => { running -= 1; resolve(); },
        reject: (e) => { running -= 1; reject(e); },
      });
    });
  });
  return { save, pending, maxRunning: () => maxRunning };
}

describe('createAutosaver', () => {
  afterEach(() => vi.useRealTimers());

  it('debounce: две правки за 400 мс — один save', async () => {
    vi.useFakeTimers();
    const save = vi.fn().mockResolvedValue();
    const a = createAutosaver({ delayMs: 400, save });
    a.schedule(); await vi.advanceTimersByTimeAsync(200); a.schedule();
    await vi.advanceTimersByTimeAsync(399); expect(save).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1); expect(save).toHaveBeenCalledTimes(1);
  });

  it('правка во время идущего save — ровно один следующий save после него, не параллельно', async () => {
    vi.useFakeTimers();
    const h = heldSave();
    const a = createAutosaver({ delayMs: 400, save: h.save });
    a.schedule();
    await vi.advanceTimersByTimeAsync(400);
    expect(h.save).toHaveBeenCalledTimes(1);
    a.schedule();
    await vi.advanceTimersByTimeAsync(400);
    a.schedule();
    await vi.advanceTimersByTimeAsync(400);
    expect(h.save).toHaveBeenCalledTimes(1);
    h.pending[0].resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(h.save).toHaveBeenCalledTimes(2);
    h.pending[1].resolve();
    await vi.advanceTimersByTimeAsync(1000);
    expect(h.save).toHaveBeenCalledTimes(2);
    expect(h.maxRunning()).toBe(1);
    expect(a.pending()).toBe(false);
  });

  it('flush сразу пишет отложенное и ждёт его', async () => {
    vi.useFakeTimers();
    const save = vi.fn().mockResolvedValue();
    const a = createAutosaver({ delayMs: 400, save });
    a.schedule();
    expect(a.pending()).toBe(true);
    await a.flush();
    expect(save).toHaveBeenCalledTimes(1);
    expect(a.pending()).toBe(false);
    await vi.advanceTimersByTimeAsync(1000);
    expect(save).toHaveBeenCalledTimes(1);
  });

  it('flush во время идущего save ждёт его и отложенный следом', async () => {
    vi.useFakeTimers();
    const h = heldSave();
    const a = createAutosaver({ delayMs: 400, save: h.save });
    a.schedule();
    await vi.advanceTimersByTimeAsync(400);
    a.schedule();
    let done = false;
    const flushed = a.flush().then(() => { done = true; });
    await vi.advanceTimersByTimeAsync(0);
    expect(done).toBe(false);
    h.pending[0].resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(h.save).toHaveBeenCalledTimes(2);
    expect(done).toBe(false);
    h.pending[1].resolve();
    await flushed;
    expect(h.maxRunning()).toBe(1);
    expect(a.pending()).toBe(false);
  });

  it('flush без правок не зовёт save', async () => {
    const save = vi.fn().mockResolvedValue();
    const a = createAutosaver({ delayMs: 400, save });
    await a.flush();
    expect(save).not.toHaveBeenCalled();
  });

  it('отказ save не выключает автосохранение и не вешает flush', async () => {
    vi.useFakeTimers();
    const save = vi.fn().mockRejectedValueOnce(new Error('bad')).mockResolvedValue();
    const a = createAutosaver({ delayMs: 400, save });
    a.schedule();
    await vi.advanceTimersByTimeAsync(400);
    expect(save).toHaveBeenCalledTimes(1);
    expect(a.pending()).toBe(false);
    a.schedule();
    await vi.advanceTimersByTimeAsync(400);
    expect(save).toHaveBeenCalledTimes(2);
    save.mockRejectedValueOnce(new Error('bad again'));
    a.schedule();
    await expect(a.flush()).resolves.toBeUndefined();
    expect(save).toHaveBeenCalledTimes(3);
    expect(a.pending()).toBe(false);
  });
});

it('normalizeLines', () => expect(normalizeLines(' 1,6 \n\n1,7\n')).toBe('1,6\n1,7'));
it('sameJson', () => {
  expect(sameJson({ a: [1] }, { a: [1] })).toBe(true);
  expect(sameJson({ a: [1] }, { a: [2] })).toBe(false);
});
