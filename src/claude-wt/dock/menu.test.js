import { describe, it, expect, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import { normalizeDockMenu, mapPath, localPathOf, menuItems, agentMenuItems } from './menu.js';
import { createMenuOpeners, findZed } from './menu-open.js';

const PR = 'https://github.com/owner/repo/pull/7';
const cfg = { pathMap: { remote: '/home/u', local: 'V:' }, zedExe: 'C:\\Zed\\Zed.exe', zedSshHost: '' };
const ids = (items) => items.map((i) => i?.label ?? '');

describe('normalizeDockMenu', () => {
  it('умолчания и мусор', () => {
    expect(normalizeDockMenu()).toEqual({ timeoutMs: 10_000, pathMap: { remote: '', local: '' }, zed: '', zedSshHost: '' });
    expect(normalizeDockMenu({ timeoutMs: 5, pathMap: 'x', zed: 3 }).timeoutMs).toBe(10_000);
    expect(normalizeDockMenu({ timeoutMs: '15000', pathMap: { remote: ' /home/u ', local: 'V:' } }))
      .toMatchObject({ timeoutMs: 15_000, pathMap: { remote: '/home/u', local: 'V:' } });
  });
});

describe('mapPath / localPathOf', () => {
  it('каталог под remote → путь на диске с обратным слэшем', () => {
    expect(mapPath('/home/u/projects/a b', cfg.pathMap)).toBe('V:\\projects\\a b');
    expect(mapPath('/home/u/', cfg.pathMap)).toBe('V:\\');
    expect(mapPath('/home/user2/x', cfg.pathMap)).toBe(null);
    expect(mapPath('/home/u/x', { remote: '', local: 'V:' })).toBe(null);
    expect(mapPath('/home/u/x', { remote: '/home/u', local: '/mnt/v' })).toBe('/mnt/v/x');
  });

  it('свой путь Windows — как есть; управляющие символы — нет пути', () => {
    expect(localPathOf('C:\\projects\\x', cfg.pathMap)).toBe('C:\\projects\\x');
    expect(localPathOf('/home/u/a\nb', cfg.pathMap)).toBe(null);
    expect(localPathOf('', cfg.pathMap)).toBe(null);
  });
});

describe('menuItems', () => {
  const session = { id: 's', cwd: '/home/u/projects/demo', pr_url: PR, vendor: '' };

  it('всё есть — пять пунктов с целями', () => {
    const items = menuItems(session, cfg);
    expect(ids(items)).toEqual(['terminal', 'zed', 'explorer', 'agent', 'pr #7']);
    expect(items.map((i) => i.target)).toEqual([
      '/home/u/projects/demo', 'V:\\projects\\demo', 'V:\\projects\\demo', '/home/u/projects/demo', PR,
    ]);
  });

  it('у сессии с окном первым — show, terminal — его удержание', () => {
    const [first] = menuItems({ ...session, window: true }, cfg);
    expect(first).toEqual({ id: 'show', label: 'show', target: 's', hold: { id: 'terminal', label: 'terminal', target: '/home/u/projects/demo' } });
    // Каталог Windows: шелла по ssh нет, удерживать нечего.
    expect(menuItems({ ...session, window: true, cwd: 'C:\\p' }, cfg)[0]).toEqual({ id: 'show', label: 'show', target: 's' });
  });

  it('нет сессии — пять пустых', () => {
    expect(menuItems(null, cfg)).toEqual([null, null, null, null, null]);
  });

  it('без pr_url или с чужой ссылкой — pr пустой', () => {
    expect(ids(menuItems({ ...session, pr_url: '' }, cfg))[4]).toBe('');
    expect(ids(menuItems({ ...session, pr_url: 'https://evil.example/pull/1' }, cfg))[4]).toBe('');
  });

  it('без cwd — пусто всё, кроме pr', () => {
    expect(ids(menuItems({ ...session, cwd: '' }, cfg))).toEqual(['', '', '', '', 'pr #7']);
  });

  it('без карты путей — explorer и zed пустые; Zed не найден — zed пустой', () => {
    expect(ids(menuItems(session, { ...cfg, pathMap: { remote: '', local: '' } }))).toEqual(['terminal', '', '', 'agent', 'pr #7']);
    expect(ids(menuItems(session, { ...cfg, zedExe: '' }))[1]).toBe('');
  });

  it('zedSshHost — Zed по ssh, путь закодирован по сегментам', () => {
    const items = menuItems({ ...session, cwd: '/home/u/a b' }, { ...cfg, zedSshHost: 'pc-virt' });
    expect(items[1].target).toBe('ssh://pc-virt/home/u/a%20b');
  });

  it('каталог Windows — без terminal и agent', () => {
    expect(ids(menuItems({ ...session, cwd: 'C:\\p\\x' }, cfg))).toEqual(['', 'zed', 'explorer', '', 'pr #7']);
  });

  it('у codex-сессии клавиша agent есть: другой агент найдётся', () => {
    expect(ids(menuItems({ ...session, vendor: 'codex' }, cfg))[3]).toBe('agent');
  });

  it('каталог с ; — terminal и agent пустые (codexCwdProblem)', () => {
    expect(ids(menuItems({ ...session, cwd: '/home/u/a;b' }, cfg))).toEqual(['', 'zed', 'explorer', '', 'pr #7']);
  });
});

describe('agentMenuItems', () => {
  const session = { id: 's', cwd: '/home/u/p', vendor: '' };
  const labels = (items) => items.map((i) => i?.label ?? null);

  it('Claude — codex и agy, цель — каталог сессии', () => {
    const items = agentMenuItems(session);
    expect(labels(items)).toEqual(['codex', 'agy', null, null, null]);
    expect(items[1]).toEqual({ id: 'open-agent', vendor: 'agy', label: 'agy', target: '/home/u/p' });
  });

  it('агента самой сессии в списке нет', () => {
    expect(labels(agentMenuItems({ ...session, vendor: 'codex' }))).toEqual(['agy', null, null, null, null]);
    expect(labels(agentMenuItems({ ...session, vendor: 'agy' }))).toEqual(['codex', null, null, null, null]);
  });

  it('каталог Windows, с ; или нет сессии — все пустые', () => {
    const empty = [null, null, null, null, null];
    expect(agentMenuItems({ ...session, cwd: 'C:\\p\\x' })).toEqual(empty);
    expect(agentMenuItems({ ...session, cwd: '/home/u/a;b' })).toEqual(empty);
    expect(agentMenuItems(null)).toEqual(empty);
  });
});

describe('findZed', () => {
  it('свой путь, иначе LOCALAPPDATA\\Programs, иначе ProgramFiles', () => {
    const env = { LOCALAPPDATA: 'C:\\Users\\u\\AppData\\Local', ProgramFiles: 'C:\\Program Files' };
    expect(findZed({ zed: 'D:\\z.exe' }, { env, exists: () => true })).toBe('D:\\z.exe');
    expect(findZed({ zed: 'D:\\z.exe' }, { env, exists: () => false })).toBe('');
    expect(findZed({}, { env, exists: (p) => p.startsWith('C:\\Users') })).toBe('C:\\Users\\u\\AppData\\Local\\Programs\\Zed\\Zed.exe');
    expect(findZed({}, { env, exists: (p) => p.startsWith('C:\\Program Files') })).toBe('C:\\Program Files\\Zed\\Zed.exe');
    expect(findZed({}, { env, exists: () => false })).toBe('');
  });
});

describe('createMenuOpeners', () => {
  const child = (event, arg) => {
    const c = new EventEmitter();
    c.unref = vi.fn();
    setImmediate(() => c.emit(event, arg));
    return c;
  };

  it('explorer, zed, pr — свой процесс без шелла, отдельно', async () => {
    const spawned = [];
    const spawnProcess = vi.fn((command, args, opts) => { spawned.push([command, args, opts.detached]); return child('spawn'); });
    const o = createMenuOpeners({ winMan: {}, spawnProcess });
    expect(await o.explorer({ target: 'V:\\p\\a&b' })).toEqual({ ok: true, action: 'explorer' });
    expect(await o.zed({ target: 'V:\\p' }, { zedExe: 'C:\\Zed\\Zed.exe' })).toEqual({ ok: true, action: 'zed' });
    expect(await o.pr({ target: PR })).toEqual({ ok: true, action: 'pr' });
    expect(spawned).toEqual([
      ['explorer.exe', ['V:\\p\\a&b'], true],
      ['C:\\Zed\\Zed.exe', ['V:\\p'], true],
      ['rundll32.exe', ['url.dll,FileProtocolHandler', PR], true],
    ]);
  });

  it('процесс не стартовал — ok: false с причиной, служба не падает', async () => {
    const o = createMenuOpeners({ winMan: {}, spawnProcess: () => child('error', new Error('spawn ENOENT')) });
    expect(await o.explorer({ target: 'V:\\p' })).toMatchObject({ ok: false, reason: 'spawn ENOENT' });
    const throws = createMenuOpeners({ winMan: {}, spawnProcess: () => { throw new Error('bad'); } });
    expect(await throws.pr({ target: PR })).toMatchObject({ ok: false, reason: 'bad' });
  });

  it('terminal и open-agent — окна менеджера в каталоге', async () => {
    const winMan = { openShellInDir: vi.fn(async () => ({ ok: true, action: 'shell' })), openAgentInDir: vi.fn(async () => ({ ok: true, action: 'codex-new' })) };
    const o = createMenuOpeners({ winMan });
    await o.terminal({ target: '/home/u/p' });
    await o['open-agent']({ id: 'open-agent', vendor: 'agy', target: '/home/u/p' });
    expect(winMan.openShellInDir).toHaveBeenCalledWith({ cwd: '/home/u/p' });
    expect(winMan.openAgentInDir).toHaveBeenCalledWith('agy', { cwd: '/home/u/p' });
  });
});
