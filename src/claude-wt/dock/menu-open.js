// src/claude-wt/dock/menu-open.js
/**
 * Что делают пункты меню «ещё…» доски (menu.js). Каждый открывает окно и
 * ничего не печатает в терминал.
 *
 * - `terminal`, `open-agent` — новое окно терминала по шаблону менеджера
 *   (`openShellInDir`, `openAgentInDir`), как у просьб пикера.
 * - `zed`, `explorer`, `pr` — свои процессы, без шелла: ни `cmd /c start`, ни
 *   склейки строки, поэтому `&`, `%` и кавычки в пути ничего не значат.
 *   Браузер — `rundll32 url.dll,FileProtocolHandler`, открывашка ссылок
 *   Windows по умолчанию.
 *
 * Ответ — `{ok, action?, reason?}`, как у `openAgentInDir`.
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

/**
 * Zed.exe: свой путь из `dockMenu.zed`, иначе там, где его ставит установщик
 * (те же места, что у `resolve` в editor.rs пикера). Не нашёлся — `''`.
 */
function findZed(cfg, { env = process.env, exists = fs.existsSync } = {}) {
  if (cfg?.zed) return exists(cfg.zed) ? cfg.zed : '';
  const roots = [
    env.LOCALAPPDATA && path.win32.join(env.LOCALAPPDATA, 'Programs'),
    env.ProgramFiles,
  ].filter(Boolean);
  return roots.map((root) => path.win32.join(root, 'Zed', 'Zed.exe')).find((p) => exists(p)) ?? '';
}

/**
 * Запустить процесс отдельно и не ждать его. Ответ — когда процесс стартовал
 * или не смог: без подписки на `error` ENOENT уронил бы службу.
 */
function launch(spawnProcess, command, args) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawnProcess(command, args, { detached: true, stdio: 'ignore', windowsHide: false });
    } catch (e) {
      resolve({ ok: false, reason: e.message });
      return;
    }
    child.once('error', (e) => resolve({ ok: false, reason: e.message }));
    child.once('spawn', () => {
      child.unref();
      resolve({ ok: true });
    });
  });
}

/** Открывашки пунктов: `{terminal, zed, explorer, open-agent, pr}`, каждая — `(item, cfg) => Promise`. */
function createMenuOpeners({ winMan, spawnProcess = spawn }) {
  const opened = async (exe, args, action) => ({ ...await launch(spawnProcess, exe, args), action });
  return {
    terminal: (item) => winMan.openShellInDir({ cwd: item.target }),
    'open-agent': (item) => winMan.openAgentInDir(item.vendor, { cwd: item.target }),
    zed: async (item, cfg) => {
      const exe = cfg?.zedExe || findZed(cfg);
      if (!exe) return { ok: false, reason: 'Zed.exe не найден' };
      return opened(exe, [item.target], 'zed');
    },
    explorer: (item) => opened('explorer.exe', [item.target], 'explorer'),
    pr: (item) => opened('rundll32.exe', ['url.dll,FileProtocolHandler', item.target], 'pr'),
  };
}

export { createMenuOpeners, findZed };
