import { describe, it, expect, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import { createPickerPipe, readSessionId } from './picker-pipe.js';

/** Канал-заглушка: `behave(socket)` играет пикер после `connect`. */
function fake(behave, { connects = true } = {}) {
  const socket = new EventEmitter();
  socket.write = vi.fn();
  socket.destroy = vi.fn();
  const connect = vi.fn(() => {
    queueMicrotask(() => {
      if (connects) socket.emit('connect');
      behave(socket);
    });
    return socket;
  });
  const pipe = createPickerPipe({ connect, sessionId: async () => 1, timeoutMs: 20 });
  return { pipe, socket, connect };
}

describe('picker-pipe', () => {
  it('сообщение — один write JSON в канал своего сеанса, ответ 1 — ok', async () => {
    const { pipe, socket, connect } = fake((s) => s.emit('data', Buffer.from('1')));
    expect(await pipe.send({ open: 'list' })).toEqual({ ok: true });
    expect(connect).toHaveBeenCalledWith('\\\\.\\pipe\\ccfzf-picker-view-1');
    expect(socket.write.mock.calls).toEqual([['{"open":"list"}']]);
  });

  it('пикер отключает канал после ответа: EPIPE следом ответа не отменяет', async () => {
    const { pipe } = fake((s) => {
      s.emit('data', Buffer.from('1'));
      s.emit('error', Object.assign(new Error('read EPIPE'), { code: 'EPIPE' }));
      s.emit('close');
    });
    expect(await pipe.send({ open: 'list' })).toEqual({ ok: true });
  });

  it('ответ 0, нет пикера, молчание, обрыв без ответа — отказ с причиной, а не исключение', async () => {
    const zero = fake((s) => s.emit('data', Buffer.from('0')));
    expect(await zero.pipe.send({})).toEqual({ ok: false, reason: 'пикер не принял' });
    const none = fake((s) => s.emit('error', Object.assign(new Error('x'), { code: 'ENOENT' })), { connects: false });
    expect(await none.pipe.send({})).toEqual({ ok: false, reason: 'пикер не запущен', absent: true });
    expect(none.socket.write).not.toHaveBeenCalled();
    const silent = fake(() => {});
    expect(await silent.pipe.send({})).toEqual({ ok: false, reason: 'пикер не ответил' });
    expect(silent.socket.destroy).toHaveBeenCalled();
    const closed = fake((s) => s.emit('close'));
    expect(await closed.pipe.send({})).toEqual({ ok: false, reason: 'пикер закрыл канал без ответа' });
  });

  it('номер сеанса не прочитан — отказ, и в следующий раз спрашивается снова', async () => {
    const sessionId = vi.fn(async () => null);
    const connect = vi.fn();
    const pipe = createPickerPipe({ connect, sessionId });
    expect((await pipe.send({})).ok).toBe(false);
    await pipe.send({});
    expect(sessionId).toHaveBeenCalledTimes(2);
    expect(connect).not.toHaveBeenCalled();
  });

  it('номер сеанса — четвёртое поле tasklist; отказ и мусор — null', async () => {
    const answer = (error, out) => (cmd, args, opts, done) => done(error, out);
    expect(await readSessionId(answer(null, '"node.exe","4321","Console","3","50 000 K"\r\n'))).toBe(3);
    expect(await readSessionId(answer(null, 'INFO: No tasks are running.\r\n'))).toBe(null);
    expect(await readSessionId(answer(new Error('no'), ''))).toBe(null);
  });
});
