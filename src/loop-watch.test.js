import { describe, it, expect, vi } from 'vitest';
import { startLoopWatch, LOOP_STEP_MS } from './loop-watch.js';

function setup() {
  let time = 1000;
  let tick;
  const timer = { unref: vi.fn() };
  const clearIntervalFn = vi.fn();
  const watch = startLoopWatch({
    clock: () => time,
    setIntervalFn: (fn, ms) => {
      expect(ms).toBe(LOOP_STEP_MS);
      tick = fn;
      return timer;
    },
    clearIntervalFn,
  });
  return { watch, timer, clearIntervalFn, after: (ms) => { time += ms; }, fire: () => tick() };
}

describe('startLoopWatch', () => {
  it('вовремя сработавший таймер — задержки нет', () => {
    const { watch, after, fire } = setup();
    for (let i = 0; i < 5; i += 1) {
      after(LOOP_STEP_MS);
      fire();
    }
    expect(watch.maxMs()).toBe(0);
  });

  it('берёт самую долгую задержку, а не последнюю', () => {
    const { watch, after, fire } = setup();
    for (const late of [5, 300, 20]) {
      after(LOOP_STEP_MS + late);
      fire();
    }
    expect(watch.maxMs()).toBe(300);
  });

  it('видит блокировку до первого срабатывания и после последнего', () => {
    // В начале нажатия идёт синхронный checkSession, а в конце кадр:
    // гистограмма monitorEventLoopDelay обоих не замечает.
    const first = setup();
    first.after(LOOP_STEP_MS + 40);
    expect(first.watch.maxMs()).toBe(40);
    first.fire();
    first.after(LOOP_STEP_MS + 70);
    expect(first.watch.maxMs()).toBe(70);
  });

  it('не держит процесс и останавливается', () => {
    const { watch, timer, clearIntervalFn } = setup();
    expect(timer.unref).toHaveBeenCalledOnce();
    watch.stop();
    expect(clearIntervalFn).toHaveBeenCalledWith(timer);
  });

  it('замечает настоящую блокировку', () => {
    const watch = startLoopWatch();
    const until = performance.now() + 60;
    while (performance.now() < until) { /* занять цикл */ }
    expect(watch.maxMs()).toBeGreaterThanOrEqual(60 - LOOP_STEP_MS - 1);
    watch.stop();
  });
});
