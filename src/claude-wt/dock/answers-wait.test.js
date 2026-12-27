import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createAnswersWait, ACTIVE_CHECK_MS, REBUILD_MS, MAX_WAIT_MS, WAIT_HEADER } from './answers-wait.js';

describe('createAnswersWait', () => {
  let hwnd;
  let version;
  let frame;
  let activeWindowId;
  let waiting;

  beforeEach(() => {
    vi.useFakeTimers();
    hwnd = 1;
    version = 'v1';
    frame = vi.fn(() => ({ version, keys: [] }));
    activeWindowId = vi.fn(() => hwnd);
    waiting = createAnswersWait({ frame, activeWindowId });
  });

  afterEach(() => {
    waiting.stop();
    vi.useRealTimers();
  });

  /** Состояние промиса без ожидания: 'pending' или его значение. */
  async function peek(promise) {
    const marker = Symbol('pending');
    const value = await Promise.race([promise, Promise.resolve(marker)]);
    return value === marker ? 'pending' : value;
  }

  it('константы: 100 мс, 1 с, предел 10 с, имя заголовка', () => {
    expect(ACTIVE_CHECK_MS).toBe(100);
    expect(REBUILD_MS).toBe(1000);
    expect(MAX_WAIT_MS).toBe(10000);
    expect(WAIT_HEADER).toBe('X-Answers-Wait');
  });

  it('ждёт до срока и отдаёт null, после — ни одного таймера', async () => {
    const { promise } = waiting.wait('v1', 8000);
    vi.advanceTimersByTime(7999);
    expect(await peek(promise)).toBe('pending');
    vi.advanceTimersByTime(1);
    expect(await promise).toBe(null);
    expect(waiting.size()).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('смена окна — кадр собирается на ближайшем тике', async () => {
    const { promise } = waiting.wait('v1', 8000);
    vi.advanceTimersByTime(ACTIVE_CHECK_MS);
    expect(frame).not.toHaveBeenCalled();
    hwnd = 2;
    version = 'v2';
    vi.advanceTimersByTime(ACTIVE_CHECK_MS);
    expect(frame).toHaveBeenCalledOnce();
    expect(await promise).toEqual({ version: 'v2', keys: [] });
    expect(vi.getTimerCount()).toBe(0);
  });

  it('то же окно — кадр собирается раз в REBUILD_MS', async () => {
    const { promise } = waiting.wait('v1', 8000);
    vi.advanceTimersByTime(REBUILD_MS - ACTIVE_CHECK_MS);
    expect(frame).not.toHaveBeenCalled();
    version = 'v2';
    vi.advanceTimersByTime(ACTIVE_CHECK_MS);
    expect(frame).toHaveBeenCalledOnce();
    expect(await promise).toEqual({ version: 'v2', keys: [] });
  });

  it('кадр той же версии — ждёт дальше', async () => {
    const { promise } = waiting.wait('v1', 8000);
    hwnd = 2;
    vi.advanceTimersByTime(ACTIVE_CHECK_MS);
    expect(frame).toHaveBeenCalledOnce();
    expect(await peek(promise)).toBe('pending');
    expect(waiting.size()).toBe(1);
  });

  it('окно ушло и вернулось между тиками — сборки нет', async () => {
    const { promise } = waiting.wait('v1', 8000);
    hwnd = 2;
    hwnd = 1;
    vi.advanceTimersByTime(ACTIVE_CHECK_MS * 3);
    expect(frame).not.toHaveBeenCalled();
    expect(await peek(promise)).toBe('pending');
  });

  it('cancel снимает ждущего и все таймеры', () => {
    const { cancel } = waiting.wait('v1', 8000);
    expect(vi.getTimerCount()).toBeGreaterThan(0);
    cancel();
    cancel();
    expect(waiting.size()).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
    vi.advanceTimersByTime(REBUILD_MS * 3);
    expect(activeWindowId).toHaveBeenCalledTimes(1);
  });

  it('нет ждущих — нет проверок окна и сборок', () => {
    vi.advanceTimersByTime(REBUILD_MS * 5);
    expect(activeWindowId).not.toHaveBeenCalled();
    expect(frame).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('несколько ждущих: новый кадр получает тот, чья версия устарела', async () => {
    const a = waiting.wait('v1', 8000);
    const b = waiting.wait('v2', 8000);
    version = 'v2';
    hwnd = 2;
    vi.advanceTimersByTime(ACTIVE_CHECK_MS);
    expect(await a.promise).toEqual({ version: 'v2', keys: [] });
    expect(await peek(b.promise)).toBe('pending');
    expect(waiting.size()).toBe(1);
  });

  it('срок обрезается до MAX_WAIT_MS', async () => {
    const { promise } = waiting.wait('v1', 60000);
    vi.advanceTimersByTime(MAX_WAIT_MS);
    expect(await promise).toBe(null);
  });

  it('frame бросил — ждущие отклонены, таймеров нет, следующий ждущий работает', async () => {
    const { promise } = waiting.wait('v1', 8000);
    frame.mockImplementationOnce(() => { throw new Error('boom'); });
    hwnd = 2;
    vi.advanceTimersByTime(ACTIVE_CHECK_MS);
    await expect(promise).rejects.toThrow('boom');
    expect(waiting.size()).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
    const next = waiting.wait('v1', 100);
    vi.advanceTimersByTime(100);
    expect(await next.promise).toBe(null);
  });

  it('activeWindowId бросил — считается сменой окна, кадр собирается', async () => {
    const { promise } = waiting.wait('v1', 8000);
    activeWindowId.mockImplementationOnce(() => { throw new Error('addon'); });
    version = 'v2';
    vi.advanceTimersByTime(ACTIVE_CHECK_MS);
    expect(await promise).toEqual({ version: 'v2', keys: [] });
  });

  it('poke собирает кадр сразу', async () => {
    const { promise } = waiting.wait('v1', 8000);
    version = 'v2';
    waiting.poke();
    expect(await promise).toEqual({ version: 'v2', keys: [] });
  });

  it('poke без ждущих ничего не собирает', () => {
    waiting.poke();
    expect(frame).not.toHaveBeenCalled();
  });

  it('stop отдаёт всем null и снимает таймеры', async () => {
    const a = waiting.wait('v1', 8000);
    const b = waiting.wait('v1', 8000);
    waiting.stop();
    expect(await a.promise).toBe(null);
    expect(await b.promise).toBe(null);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('без activeWindowId, частота из checkMs/rebuildMs (слоты): frame() не чаще раза в 2 с', async () => {
    waiting.stop();
    frame.mockClear();
    const slots = createAnswersWait({ frame, checkMs: 2000, rebuildMs: 2000 });
    const { promise } = slots.wait('v1', 9000);
    vi.advanceTimersByTime(1999);
    expect(frame).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(frame).toHaveBeenCalledOnce();
    expect(await peek(promise)).toBe('pending');
    version = 'v2';
    vi.advanceTimersByTime(1999);
    expect(frame).toHaveBeenCalledOnce();
    vi.advanceTimersByTime(1);
    expect(await promise).toEqual({ version: 'v2', keys: [] });
    expect(vi.getTimerCount()).toBe(0);
  });

  it('таймер сработал на миллисекунду раньше по часам — кадр собирается на этом тике', () => {
    waiting.stop();
    frame.mockClear();
    let early = 0;
    const slots = createAnswersWait({ frame, checkMs: 2000, rebuildMs: 2000, now: () => Date.now() - early });
    slots.wait('v1', 9000);
    early = 1;
    vi.advanceTimersByTime(2000);
    expect(frame).toHaveBeenCalledOnce();
    slots.stop();
  });
});
