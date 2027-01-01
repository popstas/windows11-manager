/**
 * Окно с сессией на входящий файл из Telegram.
 *
 * Дорога та же, что у проектного хоткея в ветке «открыть новую»
 * (`openClaudeProject` с `reuseOpen: false`): терминал из реестра, профиль по
 * `cwd` из `claudeWt.projects`, `focusSpawnedWindow` по имени сессии. Поиска
 * уже открытого окна нет намеренно — каждая пересылка своя сессия, даже если
 * окно прошлой ещё открыто.
 *
 * Отличается только удалённая команда: шаблон `claudeWt.launchInbox`, а не
 * `launchNew` — на той стороне запускается скрипт vault'а, а уже он зовёт
 * `claude -n <имя> …`. Имя сессии он обязан передать без изменений: по нему
 * здесь ищется окно.
 *
 * Без `script`, но со `skill` — шаблон `claudeWt.launchInboxSpec`: на той
 * стороне `claude-wt inbox open --spec <base64>` (ccfzf), всё остальное та же
 * дорога. Параметры — один base64-JSON (`inbox-spec-helpers.js`).
 *
 * У дороги со `skill` id сессии придумывается здесь и всегда едет в spec: по
 * нему обёртка переподключения возвращает ту же сессию после обрыва ssh
 * (`retry` — шаблон `claudeWt.launch`), и на него же ставится отметка скрытого
 * запуска (`background`) — тот же приём, что у `openClaudeProject`. У дороги со
 * `script` id передать нечем: ни обёртки, ни скрытого запуска. Остальные окна
 * видны и фокуса не берут.
 */
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { getWindows, getActiveWindowId } from '../windows.js';
import { spawnTerminal, minimizeNewWindow } from './background-window.js';
import { getClaudeWtConfig, isTerminalWindow } from './index.js';
import { planWtLaunch, profileForTerminal } from './project-helpers.js';
import { chooseTerminal } from './terminal-helpers.js';
import { findOpenTerminalByTitle, focusSpawnedWindow } from './project.js';
import { buildInboxSpec, encodeInboxSpec } from './inbox-spec-helpers.js';
import { startTiming } from './timing.js';

/**
 * Открыть окно и дождаться, пока оно найдётся и получит фокус.
 *
 * `background: true` со `skill` и переданным `markBackground` — окно сворачивается
 * без фокуса, отметка (`inbox: true`) ставится до spawn. В остальных случаях окно
 * видно и фокуса не берёт (`raise: false`). `focused` в ответе значит «окно
 * нашлось», а не «получило фокус».
 *
 * В отличие от `openClaudeProject`, хвост с фокусом здесь ждут: зовёт не
 * роутер, которому надо ответить сразу, а очередь наблюдателя, и следующую
 * пересылку она откроет только после того, как окно этой нашлось, — иначе
 * пачка файлов дала бы пачку окон, дерущихся за фокус.
 *
 * @returns {Promise<{ ok: boolean, action?: string, reason?: string, sessionName?: string, focused?: boolean }>}
 */
async function openInboxSession({
  file, name, cwd, script, terminal, background = false,
  inbox, skill, canonicalName, once, processedDir, duplicatesDir, log, retry, markBackground,
} = {}, deps = {}) {
  const {
    cfg = getClaudeWtConfig(),
    spawnProcess = spawn,
    focusByTitle = focusSpawnedWindow,
    listWindows = () => getWindows().filter(isTerminalWindow),
    minimizeNew = minimizeNewWindow,
    activeId = getActiveWindowId,
  } = deps;
  // Скрипт — как раньше; нет скрипта — spec со скиллом.
  const viaSpec = !script;
  if (![file, name, cwd, viaSpec ? skill : script].every(v => typeof v === 'string' && v)) {
    return { ok: false, reason: `file, name, cwd and ${viaSpec ? 'skill' : 'script'} are required` };
  }
  const mark = deps.mark ?? startTiming(`inbox ${name}`);
  const block = viaSpec ? 'launchInboxSpec' : 'launchInbox';
  const { chosen, message } = chooseTerminal(terminal, cfg, block);
  if (message) console.error(message);
  if (!Array.isArray(cfg[block]?.args) || !cfg[block].args.length) {
    return { ok: false, reason: `claudeWt.${block}.args is empty` };
  }
  // Не вышло спрятать — окно открывается видимым: входящее не теряется.
  let hidden = null;
  const sessionId = viaSpec ? randomUUID() : undefined;
  let known;
  let prevActive = 0;
  if (background && viaSpec) {
    try {
      if (typeof markBackground !== 'function') throw new Error('this process keeps no background marks');
      known = new Set(listWindows().map(w => w.id));
      prevActive = activeId();
      hidden = markBackground(sessionId, name, { inbox: true });
    } catch (e) {
      console.warn(`[claude-wt] ${name}: cannot run in background, window is shown: ${e.message}`);
    }
  }
  const specB64 = viaSpec
    ? encodeInboxSpec(buildInboxSpec({ inbox, file, name, canonicalName, skill, once, processedDir, duplicatesDir, log, retry, sessionId }))
    : '';
  const { command, args } = planWtLaunch({
    launch: cfg[block],
    vars: { cwd, name, file, script, specB64, sessionId },
    profile: profileForTerminal(cwd, chosen.name, cfg),
    terminal: chosen.entry,
    retry: viaSpec ? cfg.launch : undefined,
  });
  if (!command) {
    hidden?.drop();
    return { ok: false, reason: 'claudeWt: no terminal named by the config' };
  }
  mark('plan');
  let pid;
  try {
    pid = spawnTerminal(spawnProcess, command, args, hidden && cfg);
  } catch (e) {
    hidden?.drop();
    return { ok: false, action: 'spawn', reason: e.message };
  }
  mark('spawn');
  let focused = false;
  try {
    if (hidden) {
      const hwnd = await minimizeNew(known, { prevActive, pid });
      if (hwnd) hidden.attach(hwnd);
      focused = Boolean(hwnd);
    } else {
      focused = Boolean(await focusByTitle(name, { mark, raise: false }));
    }
  } catch (e) {
    console.error(`[claude-wt] failed to focus ${name}: ${e.message}`);
  }
  return { ok: true, action: 'spawn', sessionName: name, focused };
}

/**
 * Есть ли открытое окно терминала с таким заголовком (имя сессии). Для
 * повтора потерянного окна: живая сессия — окно уже есть, повторять нечего.
 */
function isInboxSessionLive(name, deps = {}) {
  const { findWindow = findOpenTerminalByTitle } = deps;
  return Boolean(findWindow(name));
}

export { openInboxSession, isInboxSessionLive };
