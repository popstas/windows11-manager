// src/claude-wt/dock/menu.js
/**
 * Меню «ещё…» доски StreamDock: что стоит на пяти клавишах ответов, пока оно
 * открыто. Чистые функции, без I/O; состояние меню и нажатия — в answers.js,
 * открытие окон — в menu-open.js.
 *
 * Пункты — `terminal zed explorer agent pr`; у сессии с окном первый — `show`
 * (поднять окно), а `terminal` — его удержание. Тот же результат, что у
 * пунктов меню ccfzf-picker (`session-actions.js`): шелл в каталоге сессии на
 * pc-virt, папка в Zed, папка в Проводнике, новый агент в каталоге, PR в
 * браузере. `agent` открывает второй уровень — по клавише на агента с
 * `openNew` (`agentMenuItems`). Пункт, которому нечем работать, — пустая
 * клавиша (`null`): нет сессии, нет каталога, нет `pr_url`, нет карты путей.
 */
import { PR_URL_RE } from '../progress-helpers.js';
import { codexCwdProblem } from '../project-helpers.js';
import { vendorOf, openNewVendors } from '../vendors.js';

const MENU_IDS = ['terminal', 'zed', 'explorer', 'agent', 'pr'];
const DEFAULT_TIMEOUT_MS = 10_000;

const text = (v) => (typeof v === 'string' ? v.trim() : '');

/** `claudeWt.dockMenu` → `{timeoutMs, pathMap: {remote, local}, zed, zedSshHost}`. */
function normalizeDockMenu(raw) {
  const r = raw && typeof raw === 'object' ? raw : {};
  const t = Number(r.timeoutMs);
  const pathMap = r.pathMap && typeof r.pathMap === 'object' ? r.pathMap : {};
  return {
    timeoutMs: Number.isFinite(t) && t >= 1000 && t <= 120_000 ? Math.trunc(t) : DEFAULT_TIMEOUT_MS,
    pathMap: { remote: text(pathMap.remote), local: text(pathMap.local) },
    zed: text(r.zed),
    zedSshHost: text(r.zedSshHost),
  };
}

// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f]/;
const isWindowsPath = (p) => /^[A-Za-z]:[\\/]/.test(p);

/**
 * Каталог pc-virt → путь на этой машине по карте, как `mapPath` пикера
 * (path-map.js): вне `remote` — `null`. Разделитель — тот, что в `local`
 * (`V:` — обратный слэш).
 */
function mapPath(cwd, pathMap) {
  const remote = text(pathMap?.remote).replace(/\/+$/, '');
  const local = text(pathMap?.local);
  if (!remote || !local || !cwd.startsWith('/')) return null;
  const normalized = cwd.replace(/\/+$/, '') || '/';
  if (normalized !== remote && !normalized.startsWith(`${remote}/`)) return null;
  const sep = local.includes('/') && !local.includes('\\') ? '/' : '\\';
  const to = local.replace(/[\\/]+$/, '');
  const base = to.endsWith(':') ? `${to}${sep}` : to;
  if (normalized === remote) return base;
  const rest = normalized.slice(remote.length + 1).split('/').join(sep);
  return base.endsWith(sep) ? `${base}${rest}` : `${base}${sep}${rest}`;
}

/** Каталог сессии на этой машине: свой путь Windows как есть, путь pc-virt — по карте. */
function localPathOf(cwd, pathMap) {
  if (!cwd || CONTROL.test(cwd)) return null;
  if (isWindowsPath(cwd)) return cwd;
  return mapPath(cwd, pathMap);
}

/** Адрес Zed SSH Remote, как `sshRemoteUrl` пикера. */
function sshUrl(host, cwd) {
  return `ssh://${host}${cwd.split('/').map(encodeURIComponent).join('/')}`;
}

/** Каталог pc-virt, годный в командную строку терминала (`codexCwdProblem`), или `null`. */
const remoteCwd = (cwd) => (cwd && !codexCwdProblem(cwd) ? cwd.trim() : null);

const prNumber = (url) => /\/pull\/(\d+)$/.exec(url)?.[1] ?? '';

/**
 * Второй уровень меню («agent»): по клавише на каждого агента с `openNew`,
 * кроме агента самой сессии (у пикера «Open in Codex» у codex-сессии тоже нет);
 * остаток клавиш — `null`. Нет каталога pc-virt или сессии — все `null`.
 */
function agentMenuItems(session) {
  const target = session ? remoteCwd(text(session.cwd)) : null;
  const own = vendorOf(session?.vendor).id;
  const items = target
    ? openNewVendors().filter((r) => r.id !== own).map((r) => ({ id: 'open-agent', vendor: r.id, label: r.id, target }))
    : [];
  return MENU_IDS.map((_, i) => items[i] ?? null);
}

/**
 * Пять клавиш меню для сессии: `{id, label, target}` или `null` — пустая.
 *
 * `session` — `{id, cwd, pr_url, vendor, window}` или `null`. `cfg` — `dockMenu` и
 * `zedExe` (найденный Zed.exe; нет — клавиша `zed` пустая, если не по ssh
 * без него тоже нельзя).
 * - `terminal`, `agent` — только каталог pc-virt: у местного каталога Windows
 *   шелла по ssh нет (как `winLocal` у пикера). `agent` пустой и тогда, когда
 *   открывать некого (`agentMenuItems`).
 * - `zed` — по ssh, если задан `zedSshHost`, иначе папка на диске по карте.
 * - `explorer` — папка на диске по карте.
 * - `pr` — `pr_url` той формы, что пропускает хук (`PR_URL_RE`).
 */
function menuItems(session, cfg = {}) {
  if (!session) return MENU_IDS.map(() => null);
  const cwd = text(session.cwd);
  const remote = remoteCwd(cwd);
  const local = localPathOf(cwd, cfg.pathMap);
  const prUrl = text(session.pr_url);
  const item = (id, target, label = id) => (target ? { id, label, target } : null);
  const zedTarget = () => {
    if (!cfg.zedExe) return null;
    if (cfg.zedSshHost && remote) return sshUrl(cfg.zedSshHost, remote);
    return local;
  };
  const terminal = item('terminal', remote);
  // Окно у сессии есть — первым «show» (поднять его), прежний `terminal` — удержанием.
  const show = session.window ? { ...item('show', session.id), ...(terminal ? { hold: terminal } : {}) } : null;
  return [
    show ?? terminal,
    item('zed', zedTarget()),
    item('explorer', local),
    item('agent', agentMenuItems(session).some(Boolean) ? remote : null),
    item('pr', PR_URL_RE.test(prUrl) ? prUrl : null, `pr #${prNumber(prUrl)}`),
  ];
}

export { normalizeDockMenu, mapPath, localPathOf, menuItems, agentMenuItems };
