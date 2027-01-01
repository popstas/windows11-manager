// src/claude-wt/dock/picker-pipe.js
/**
 * Сообщения работающему пикеру по именованному каналу (`view_pipe.rs` в
 * ccfzf-picker): одно сообщение JSON — один `write`, ответ `1` или `0`.
 *
 * Канал свой у сеанса Windows, его номер — в имени. Node его не отдаёт, поэтому
 * один раз спрашиваем `tasklist` о своём процессе.
 */
import net from 'node:net';
import { execFile } from 'node:child_process';

const TIMEOUT_MS = 1500;
const pipeName = (session) => `\\\\.\\pipe\\ccfzf-picker-view-${session}`;

/** Номер сеанса своего процесса из `tasklist /FO CSV`; не прочитан — `null`. */
function readSessionId(run = execFile) {
  return new Promise((resolve) => {
    run('tasklist', ['/FI', `PID eq ${process.pid}`, '/FO', 'CSV', '/NH'], { windowsHide: true, timeout: 5000 }, (error, stdout) => {
      // "node.exe","1234","Console","1","50 000 K"
      const found = /^"[^"]*","\d+","[^"]*","(\d+)"/m.exec(String(stdout));
      resolve(error || !found ? null : Number(found[1]));
    });
  });
}

/**
 * `send(message)` → `{ok}` или `{ok: false, reason}`; не бросает. `absent` —
 * канала нет: сообщение точно не доставлено, его можно повторить.
 */
function createPickerPipe({ connect = net.connect, sessionId = readSessionId, timeoutMs = TIMEOUT_MS } = {}) {
  let session = null;

  async function send(message) {
    session ??= await sessionId();
    if (session === null) return { ok: false, reason: 'номер сеанса Windows не прочитан' };
    return new Promise((resolve) => {
      let socket = null;
      const done = (res) => {
        clearTimeout(timer);
        socket?.destroy();
        resolve(res);
      };
      const timer = setTimeout(() => done({ ok: false, reason: 'пикер не ответил' }), timeoutMs);
      try {
        socket = connect(pipeName(session));
      } catch (e) {
        done({ ok: false, reason: e.message });
        return;
      }
      socket.on('connect', () => socket.write(JSON.stringify(message)));
      socket.on('data', (chunk) => done(String(chunk).startsWith('1') ? { ok: true } : { ok: false, reason: 'пикер не принял' }));
      socket.on('error', (e) => done(e.code === 'ENOENT'
        ? { ok: false, reason: 'пикер не запущен', absent: true }
        : { ok: false, reason: e.message }));
      socket.on('close', () => done({ ok: false, reason: 'пикер закрыл канал без ответа' }));
    });
  }

  return { send };
}

export { createPickerPipe, readSessionId };
