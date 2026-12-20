/**
 * Запуск локального `wezterm cli` для кнопок ответов доски: список панелей,
 * экран, отправка текста.
 *
 * Вызовы асинхронные и с таймаутом: `spawnSync` остановил бы службу. Наружу
 * исключения не выходят — только `{ ok: false, reason }`. У `send` при отказе
 * ещё `unknown`: `false` — текст точно не ушёл (процесс не запускался), `true`
 * — неясно, и повторять отправку нельзя.
 */
import { execFile as nodeExecFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const TIMEOUT_MS = 2000;

// Экран с цветами у большого окна не влезает в умолчание execFile (1 МБ).
const MAX_OUTPUT = 8 * 1024 * 1024;

/**
 * Есть ли файл — по списку его каталога, а не через `existsSync`.
 *
 * Сокет WezTerm на Windows — точка повторной обработки (AF_UNIX), а
 * `existsSync` и `stat` открывают сам файл и могут на ней отказать, хотя сокет
 * на месте. На живой Windows не проверено; список каталога от этого не зависит.
 */
function listedInDir(file) {
  const { dir, base } = path.parse(file);
  try {
    return fs.readdirSync(dir).some((name) => name.toLowerCase() === base.toLowerCase());
  } catch {
    return false;
  }
}

async function listedInDirAsync(file) {
  const { dir, base } = path.parse(file);
  try {
    const names = await fs.promises.readdir(dir);
    return names.some(name => name.toLowerCase() === base.toLowerCase());
  } catch {
    return false;
  }
}

const isPid = (pid) => Number.isInteger(pid) && pid > 0;
// 0 — обычный номер единственной панели окна.
const isPane = (pane) => Number.isInteger(pane) && pane >= 0;

function failureText(command, err, stderr, timeoutMs) {
  const name = `wezterm cli ${command}`;
  if (err.code === 'ENOENT') return `${name}: программа не найдена`;
  if (err.killed) return `${name}: нет ответа за ${timeoutMs} мс`;
  const detail = String(stderr ?? '').trim().split(/\r?\n/)[0];
  return `${name}: ${detail || `ошибка ${err.code ?? err.signal ?? 'без кода'}`}`;
}

function createWezterm({
  execFile = nodeExecFile, env = process.env, exists = listedInDir, existsAsync = listedInDirAsync, timeoutMs = TIMEOUT_MS,
} = {}) {
  const socketFor = pid => path.win32.join(env.USERPROFILE ?? '', '.local', 'share', 'wezterm', `gui-sock-${pid}`);
  const installed = path.win32.join(env.ProgramFiles ?? '', 'WezTerm', 'wezterm.exe');

  // Only mail list needs asynchronous discovery. A stalled directory read
  // must not hold up the writer queue or start a process after timeout.
  async function discover(pid, remaining) {
    const budget = remaining();
    if (!(budget > 0)) return null;
    let timer;
    try {
      const timeout = new Promise(resolve => { timer = setTimeout(() => resolve(null), budget); });
      const probe = async () => {
        if (!await existsAsync(socketFor(pid)) || !(remaining() > 0)) return null;
        return await existsAsync(installed) ? installed : 'wezterm.exe';
      };
      return await Promise.race([probe(), timeout]);
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Один вызов. До `execFile` здесь нет ни одного `await`: `send` зовут сразу
   * после проверки активного окна, и зазора между ними быть не должно.
   */
  function run(pid, args, input, discovered, remaining) {
    const command = args[0];
    return new Promise((resolve) => {
      let started = false;
      try {
        // Сокет есть только у окна этого процесса. --no-auto-start: без него
        // cli, не найдя сокета, поднял бы wezterm-mux-server.
        const socket = socketFor(pid);
        if (!discovered && !exists(socket)) {
          resolve({ ok: false, unknown: false, reason: `нет сокета WezTerm для процесса ${pid}` });
          return;
        }
        const exe = discovered ?? (exists(installed) ? installed : 'wezterm.exe');

        let stdinError = null;
        const timeout = remaining ? remaining() : timeoutMs;
        if (remaining && !(timeout > 0)) {
          resolve({ ok: false, unknown: false, reason: 'activation expired' });
          return;
        }
        started = true;
        const child = execFile(exe, ['cli', '--no-auto-start', ...args], {
          env: { ...env, WEZTERM_UNIX_SOCKET: socket },
          encoding: 'utf8',
          timeout,
          maxBuffer: MAX_OUTPUT,
          // Иначе мелькнёт окно консоли и заберёт фокус у терминала.
          windowsHide: true,
        }, (err, stdout, stderr) => {
          if (err) {
            resolve({
              ok: false, unknown: err.code !== 'ENOENT', reason: failureText(command, err, stderr, timeout),
            });
          } else if (stdinError && input !== undefined) {
            resolve({ ok: false, unknown: true, reason: `wezterm cli ${command}: ${stdinError.message}` });
          } else {
            resolve({ ok: true, out: stdout });
          }
        });
        // Без подписчика EPIPE от упавшего процесса уронил бы всю службу.
        child.stdin.on('error', (e) => { stdinError = e; });
        child.stdin.end(input);
      } catch (e) {
        resolve({ ok: false, unknown: started, reason: `wezterm cli ${command}: ${e.message}` });
      }
    });
  }

  async function read(pid, args, remaining) {
    let discovered;
    if (remaining) {
      discovered = await discover(pid, remaining);
      if (!discovered) return { ok: false, reason: 'WezTerm discovery unavailable' };
    }
    const { ok, out, reason } = await run(pid, args, undefined, discovered, remaining);
    return ok ? { ok, out } : { ok, reason };
  }

  const badPid = (pid) => `неверный pid окна: ${pid}`;
  const badPane = (pane) => `неверный номер панели: ${pane}`;

  return {
    async list(pid, remaining) {
      if (!isPid(pid)) return { ok: false, reason: badPid(pid) };
      return read(pid, ['list', '--format', 'json'], remaining);
    },
    async getText(pid, pane) {
      if (!isPid(pid)) return { ok: false, reason: badPid(pid) };
      if (!isPane(pane)) return { ok: false, reason: badPane(pane) };
      return read(pid, ['get-text', '--escapes', '--pane-id', String(pane)]);
    },
    /** `paste: true` — вставкой, `paste: false` — как нажатия клавиш (Enter). */
    async send(pid, pane, text, { paste = true } = {}) {
      if (!isPid(pid)) return { ok: false, unknown: false, reason: badPid(pid) };
      if (!isPane(pane)) return { ok: false, unknown: false, reason: badPane(pane) };
      const args = ['send-text', '--pane-id', String(pane), ...(paste ? [] : ['--no-paste'])];
      const { ok, unknown, reason } = await run(pid, args, text);
      return ok ? { ok } : { ok, unknown, reason };
    },
  };
}

export { createWezterm, listedInDir };
