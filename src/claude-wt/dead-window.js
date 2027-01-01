/**
 * Закрыть мёртвое окно сессии: окно WezTerm осталось, а агента уже нет (`lost`
 * в дампе ccfzf). Зовут только по просьбе человека — `session-open` с `reopen`,
 * `close-window` и Send из Answer; в цикле демона ни окна, ни процессы отсюда не читаются.
 *
 * Код завершает процессы, поэтому окно, не прошедшее хоть одну проверку,
 * остаётся. Дерево процесса окна завершается, только если:
 *   - окно с заголовком сессии ровно одно среди окон терминалов, и это WezTerm;
 *   - у его процесса это единственное окно;
 *   - список процессов прочитан, и pid окна в нём — `wezterm-gui.exe`;
 *   - в дереве только то, что остаётся от вышедшего ssh (`isLeftover`): живой
 *     ssh и любая другая программа окно сохраняют;
 *   - после чтения процессов всё это про то же окно.
 */
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { getWindows } from '../windows.js';
import { boundsOf } from '../windows-helpers.js';
import { isTerminalWindow } from './index.js';
import { isWeztermPath } from './taskbar-helpers.js';
import { stripTitleDecoration } from './title-helpers.js';

const GONE_WAIT_MS = 3000;
const GONE_POLL_MS = 100;
const COMMAND_TIMEOUT_MS = 10_000;

// Что держит панель, когда ssh уже вышел: хост консоли и наша обёртка.
const LEFTOVERS = new Set(['openconsole.exe', 'conhost.exe', 'ssh-reconnect.exe']);
// Обёртка без exe: скрипт — первый аргумент node, `…/claude-wt/ssh-reconnect.js` целиком.
const NODE_WRAPPER = /^\s*(?:"[^"]*"|\S+)\s+(?:"[^"]*[\\/]claude-wt[\\/]ssh-reconnect\.js"|[^\s"]*[\\/]claude-wt[\\/]ssh-reconnect\.js)(?=\s|$)/i;

// Командная строка нужна только у node — по ней узнаётся обёртка без exe.
const PROCESS_QUERY = 'Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,Name,'
  + "@{n='c';e={ if ($_.Name -eq 'node.exe') { $_.CommandLine } }} | ConvertTo-Json -Compress";

const run = promisify(execFile);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function listProcesses(exec = run) {
  const { stdout } = await exec('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', PROCESS_QUERY], {
    timeout: COMMAND_TIMEOUT_MS, maxBuffer: 16 * 1024 * 1024, windowsHide: true,
  });
  const list = JSON.parse(stdout);
  if (!Array.isArray(list)) throw new Error('process list is not a list');
  return list.map((p) => ({ pid: p.ProcessId, ppid: p.ParentProcessId, name: String(p.Name ?? ''), cmd: p.c ?? '' }));
}

async function killTree(pid, exec = run) {
  await exec('taskkill.exe', ['/PID', String(pid), '/T', '/F'], { timeout: COMMAND_TIMEOUT_MS, windowsHide: true });
}

function isLeftover({ name, cmd }) {
  const exe = name.toLowerCase();
  return LEFTOVERS.has(exe) || (exe === 'node.exe' && NODE_WRAPPER.test(cmd));
}

function descendants(procs, root) {
  const seen = new Set([root]);
  const found = [];
  for (let queue = [root]; queue.length;) {
    const parent = queue.shift();
    for (const p of procs) {
      if (p.ppid !== parent || seen.has(p.pid)) continue;
      seen.add(p.pid);
      queue.push(p.pid);
      found.push(p);
    }
  }
  return found;
}

/** Окно сессии по имени: `{ win }` либо `{ reason }`, почему его трогать нельзя. */
function pickWindow(windows, want) {
  const named = windows.filter((w) => stripTitleDecoration(w.getTitle()) === want);
  if (!named.length) return { reason: `no window is titled ${want}` };
  if (named.length > 1) return { reason: `${named.length} windows are titled ${want}` };
  const [win] = named;
  if (!isWeztermPath(win.path)) return { reason: 'not a WezTerm window' };
  if (!win.processId) return { reason: 'window has no process id' };
  const held = windows.filter((w) => w.processId === win.processId).length;
  if (held > 1) return { reason: `process ${win.processId} holds ${held} windows` };
  return { win };
}

/**
 * @returns {Promise<{ closed: boolean, bounds?: object, reason?: string }>}
 *   `bounds` — место закрытого окна; у свёрнутого его нет. Не бросает.
 */
async function closeDeadWindow({ id, title } = {}, deps = {}) {
  const {
    listWindows = () => getWindows().filter(isTerminalWindow),
    listProcesses: processes = listProcesses,
    killTree: kill = killTree,
    wait = sleep,
    now = Date.now,
  } = deps;
  const keep = (reason) => ({ closed: false, reason });
  try {
    const want = stripTitleDecoration(title ?? '');
    if (!want) return keep('no session title');
    const first = pickWindow(listWindows(), want);
    if (!first.win) return keep(first.reason);
    const pid = first.win.processId;

    const procs = await processes();
    if (procs.find((p) => p.pid === pid)?.name.toLowerCase() !== 'wezterm-gui.exe') {
      return keep(`process ${pid} is not a listed wezterm-gui.exe`);
    }
    const busy = descendants(procs, pid).filter((p) => !isLeftover(p));
    if (busy.some((p) => p.name.toLowerCase() === 'ssh.exe')) return keep('live ssh inside');
    if (busy.length) return keep(`${busy[0].name} inside`);

    // Пока читались процессы, окно могло закрыться, а pid — уйти другому.
    const { win } = pickWindow(listWindows(), want);
    if (win?.id !== first.win.id || win.processId !== pid) return keep('the window changed while processes were read');
    const bounds = boundsOf(win);

    // taskkill ругается и тогда, когда часть дерева вышла сама: судим по окну.
    let failure = '';
    try { await kill(pid); } catch (e) { failure = e.message; }
    const deadline = now() + GONE_WAIT_MS;
    while (listWindows().some((w) => w.id === win.id)) {
      if (now() >= deadline) return keep(failure || 'the window is still open');
      await wait(GONE_POLL_MS);
    }
    console.log(`[claude-wt] ${id}: closed the dead window, process ${pid}`);
    return { closed: true, ...(bounds && { bounds }) };
  } catch (e) {
    return keep(e.message);
  }
}

export { closeDeadWindow, listProcesses, killTree };
