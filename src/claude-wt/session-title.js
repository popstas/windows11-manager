/**
 * Имя новой сессии по тексту задачи (`terminal-prompt` с `nameText`, шлёт
 * tasks-mover из Obsidian). Считает `ccfzf --session-name` на той же
 * ssh-стороне, где откроется окно; любой сбой - `''`, и сессия открывается
 * как без просьбы.
 */
import { execFile } from 'node:child_process';
import { getClaudeWtConfig } from './index.js';
import { loadLiveTitlesFor } from './sessions.js';
import { sessionNameProblem } from './session-name-helpers.js';
import { uniqueSessionName } from './telegram-inbox-helpers.js';

const NAME_TIMEOUT_MS = 3000;
// Выданное имя появляется в дампе не сразу: до тех пор оно занято здесь.
const ISSUED_TTL_MS = 60_000;
const issued = new Map();

/**
 * Argv ssh из `claudeWt.launchNew`: тот же хост, ключ и опции, что у окна
 * сессии, без `-t`, а вместо удалённой команды - расчёт имени. Текста задачи
 * здесь нет: он идёт через stdin. `null` - в шаблоне нет ssh.
 */
function nameSshArgs(cfg, head) {
  const { command, args = [] } = cfg?.launchNew ?? {};
  const argv = [command, ...args].filter(Boolean).map(String);
  const at = argv.findIndex((a) => /(^|[\\/])ssh(\.exe)?$/i.test(a));
  const host = at < 0 ? [] : argv.slice(at + 1, -1).filter((a) => !/^-t+$/.test(a));
  if (!host.length) return null;
  return ['-o', 'BatchMode=yes', ...host, `ccfzf --session-name${head ? ' head' : ''}`];
}

/** stdout `ccfzf --session-name` по ssh; отказ, обрыв по сроку - отклонение. */
function askName(args, text, run) {
  return new Promise((resolve, reject) => {
    const child = run('ssh', args, { timeout: NAME_TIMEOUT_MS, windowsHide: true }, (err, stdout, stderr) => {
      if (!err) return resolve(String(stdout));
      reject(new Error(err.killed ? `no answer in ${NAME_TIMEOUT_MS} ms` : String(stderr).trim() || err.message));
    });
    // ssh вышел, не дочитав: EPIPE без обработчика уронил бы службу.
    child.stdin?.on('error', () => {});
    child.stdin?.end(text);
  });
}

/**
 * @returns {Promise<string>} имя, свободное среди живых сессий, или `''`
 */
async function suggestSessionName(text, head, deps = {}) {
  const { cfg = getClaudeWtConfig(), run = execFile, liveTitles = loadLiveTitlesFor, now = Date.now } = deps;
  try {
    const args = nameSshArgs(cfg, head);
    if (!args) throw new Error('claudeWt.launchNew has no ssh command');
    const { name } = JSON.parse(await askName(args, text, run));
    const problem = sessionNameProblem(name);
    if (problem) throw new Error(problem);
    for (const [key, at] of issued) if (now() - at >= ISSUED_TTL_MS) issued.delete(key);
    const unique = uniqueSessionName(name, new Set([...liveTitles(cfg), ...issued.keys()]));
    issued.set(unique, now());
    return unique;
  } catch (e) {
    console.warn(`[claude-wt] session name: ${e.message}`);
    return '';
  }
}

export { nameSshArgs, suggestSessionName, NAME_TIMEOUT_MS };
