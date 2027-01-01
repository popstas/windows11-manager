import { describe, it, expect, vi } from 'vitest';

vi.mock('./project.js', () => ({ focusSpawnedWindow: vi.fn(), findOpenTerminalByTitle: vi.fn() }));
vi.mock('./index.js', () => ({ getClaudeWtConfig: vi.fn() }));

const { openInboxSession, isInboxSessionLive } = await import('./inbox.js');
const { mergeClaudeWtConfig } = await import('./daemon-helpers.js');
const { planWtLaunch } = await import('./project-helpers.js');
const { decodeInboxSpec } = await import('./inbox-spec-helpers.js');
const { minimizeNewWindow } = await import('./background-window.js');
const { isSessionUuid } = await import('./session-name-helpers.js');

// Шаблон из config.example.yaml (без printf: профиль уходит ключом wt).
const SPEC_REMOTE = `exec $SHELL -ic 'cd -- "$1" && exec ~/bin/claude-wt inbox open --spec "$2"' claude-wt '{cwd}' '{specB64}'`;
const OLD_REMOTE = `exec $SHELL -ic 'cd -- "$1" && exec "$2" "$3" "$4"' claude-wt '{cwd}' '{script}' '{file}' '{name}'`;

const cfg = mergeClaudeWtConfig({
  launchInbox: { args: ['ssh', '-A', 'popstas@pc-virt.popstas.pro', '-t', OLD_REMOTE] },
  launchInboxSpec: { args: ['ssh', '-A', 'popstas@pc-virt.popstas.pro', '-t', SPEC_REMOTE] },
  projects: [{ name: 'home', cwd: '/vault', profiles: { wt: 'Home' } }],
});

const SPEC_REQ = {
  inbox: 'yesterday',
  file: 'files/incoming-yesterday/2026-12-05.md',
  name: 'yesterday-2026-12-05',
  canonicalName: 'yesterday-2026-12-05',
  cwd: '/vault',
  skill: 'yesterday-analyze',
  once: true,
  processedDir: 'processed',
  duplicatesDir: 'duplicates',
  log: '~/log/inbox.log',
};

function run(req, over = {}) {
  const spawned = [];
  const spawnProcess = vi.fn((command, args) => {
    spawned.push({ command, args });
    return { unref() {} };
  });
  const focusByTitle = vi.fn().mockResolvedValue(true);
  return openInboxSession(req, { cfg, spawnProcess, focusByTitle, mark: () => {}, ...over })
    .then(res => ({ res, spawned, focusByTitle }));
}

describe('openInboxSession: skill → launchInboxSpec', () => {
  it('sends one base64 word with the full spec, to the same wt -> ssh route', async () => {
    const { res, spawned, focusByTitle } = await run(SPEC_REQ);
    expect(res).toEqual({ ok: true, action: 'spawn', sessionName: 'yesterday-2026-12-05', focused: true });
    expect(spawned).toHaveLength(1);
    const { command, args } = spawned[0];
    expect(command).toBe('wt.exe');
    expect(args.slice(0, 8)).toEqual(['-w', '-1', '-p', 'Home', 'ssh', '-A', 'popstas@pc-virt.popstas.pro', '-t']);
    const remote = args.at(-1);
    const m = /claude-wt '\/vault' '([A-Za-z0-9+/=]+)'$/.exec(remote);
    expect(m).not.toBeNull();
    expect(remote).not.toContain('{specB64}');
    expect(decodeInboxSpec(m[1])).toEqual({
      v: 1,
      inbox: 'yesterday',
      file: 'files/incoming-yesterday/2026-12-05.md',
      name: 'yesterday-2026-12-05',
      canonicalName: 'yesterday-2026-12-05',
      skill: 'yesterday-analyze',
      once: true,
      processedDir: 'processed',
      duplicatesDir: 'duplicates',
      log: '~/log/inbox.log',
      sessionId: expect.any(String),
    });
    expect(focusByTitle).toHaveBeenCalledWith('yesterday-2026-12-05', expect.any(Object));
  });

  it('retry: true reaches the spec; the first launch has no retry field', async () => {
    const specOf = r => decodeInboxSpec(/'([A-Za-z0-9+/=]+)'$/.exec(r.spawned[0].args.at(-1))[1]);
    expect('retry' in specOf(await run(SPEC_REQ))).toBe(false);
    expect(specOf(await run({ ...SPEC_REQ, retry: true })).retry).toBe(true);
  });

  it('missing optional spec fields get the defaults', async () => {
    const { spawned } = await run({ file: SPEC_REQ.file, name: SPEC_REQ.name, cwd: '/vault', skill: 's', inbox: 'x' });
    const spec = decodeInboxSpec(/'([A-Za-z0-9+/=]+)'$/.exec(spawned[0].args.at(-1))[1]);
    expect(spec).toMatchObject({ once: false, processedDir: 'processed', duplicatesDir: 'duplicates', log: '~/log/inbox.log', canonicalName: '' });
  });

  it('a name with a quote reaches the spec untouched: it is JSON inside base64, not shell text', async () => {
    const { spawned } = await run({ ...SPEC_REQ, name: "it's" });
    const remote = spawned[0].args.at(-1);
    expect(remote).not.toContain("it's");
    expect(decodeInboxSpec(/'([A-Za-z0-9+/=]+)'$/.exec(remote)[1]).name).toBe("it's");
  });

  it('empty launchInboxSpec refuses, naming the template, and spawns nothing', async () => {
    const { res, spawned } = await run(SPEC_REQ, { cfg: mergeClaudeWtConfig({ launchInbox: cfg.launchInbox }) });
    expect(res).toEqual({ ok: false, reason: 'claudeWt.launchInboxSpec.args is empty' });
    expect(spawned).toEqual([]);
  });

  it('neither script nor skill is refused', async () => {
    const { res, spawned } = await run({ ...SPEC_REQ, skill: '' });
    expect(res).toEqual({ ok: false, reason: 'file, name, cwd and skill are required' });
    expect(spawned).toEqual([]);
  });
});

describe('openInboxSession: скрытый запуск', () => {
  const specOf = spawned => decodeInboxSpec(/'([A-Za-z0-9+/=]+)'$/.exec(spawned.args.at(-1))[1]);

  // Окна появляются по одному на spawn; сворачивание — настоящее minimizeNewWindow.
  function desk() {
    const windows = [];
    const steps = [];
    const spawned = [];
    const marks = [];
    let hwnd = 100;
    const markBackground = vi.fn((sessionId, name, opts) => {
      steps.push('mark');
      const mark = { sessionId, name, opts, attach: vi.fn(), drop: vi.fn() };
      marks.push(mark);
      return mark;
    });
    const deps = {
      cfg,
      mark: () => {},
      markBackground,
      spawnProcess: vi.fn((command, args) => {
        steps.push('spawn');
        spawned.push({ command, args });
        const id = ++hwnd;
        windows.push({ id, minimize: vi.fn() });
        return { unref() {} };
      }),
      focusByTitle: vi.fn().mockResolvedValue(true),
      listWindows: () => [...windows],
      activeId: () => 0,
      minimizeNew: (known, opts) => minimizeNewWindow(known, {
        ...opts,
        waitForWindow: async ids => windows.find(w => !ids.has(w.id)) ?? null,
        activeId: () => 0,
        getWindow: () => null,
        focusPrev: () => {},
        log: () => {},
      }),
    };
    const open = (req = {}, over = {}) => {
      const { markBackground: mb, ...rest } = { ...deps, ...over };
      return openInboxSession({ ...SPEC_REQ, background: true, markBackground: mb, ...req }, rest);
    };
    return { open, windows, steps, spawned, marks, deps };
  }

  it('spec несёт sessionId, отметка до spawn, окно свёрнуто без фокуса по имени', async () => {
    const d = desk();
    const res = await d.open();
    const { sessionId } = specOf(d.spawned[0]);
    expect(isSessionUuid(sessionId)).toBe(true);
    expect(d.steps).toEqual(['mark', 'spawn']);
    expect(d.marks[0]).toMatchObject({ sessionId, name: SPEC_REQ.name, opts: { inbox: true } });
    expect(d.windows[0].minimize).toHaveBeenCalled();
    expect(d.marks[0].attach).toHaveBeenCalledWith(d.windows[0].id);
    expect(d.deps.focusByTitle).not.toHaveBeenCalled();
    expect(res).toMatchObject({ ok: true, focused: true });
  });

  it('background выключен — sessionId есть, окно видно без фокуса, отметки нет', async () => {
    const d = desk();
    await d.open({ background: false });
    expect(isSessionUuid(specOf(d.spawned[0]).sessionId)).toBe(true);
    expect(d.marks).toEqual([]);
    expect(d.windows[0].minimize).not.toHaveBeenCalled();
    expect(d.deps.focusByTitle).toHaveBeenCalledWith(SPEC_REQ.name, expect.objectContaining({ raise: false }));
  });

  it('inbox со script не прячется: id передать нечем', async () => {
    const d = desk();
    await d.open({ skill: undefined, script: '.scripts/telegram-incoming' });
    expect(d.marks).toEqual([]);
    expect(d.deps.focusByTitle).toHaveBeenCalledWith(SPEC_REQ.name, expect.objectContaining({ raise: false }));
  });

  it('спрятать нечем или не вышло — окно видимое, warn, входящее не теряется', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const broken = () => { throw new Error('disk full'); };
    for (const markBackground of [undefined, broken]) {
      const d = desk();
      const res = await d.open({}, { markBackground });
      expect(res.ok).toBe(true);
      expect(isSessionUuid(specOf(d.spawned[0]).sessionId)).toBe(true);
      expect(d.deps.focusByTitle).toHaveBeenCalledWith(SPEC_REQ.name, expect.objectContaining({ raise: false }));
    }
    expect(warn).toHaveBeenCalledTimes(2);
    warn.mockRestore();
  });

  it('spawn не вышел — отметка снята', async () => {
    const d = desk();
    const res = await d.open({}, { spawnProcess: () => { throw new Error('ENOENT'); } });
    expect(res).toEqual({ ok: false, action: 'spawn', reason: 'ENOENT' });
    expect(d.marks[0].drop).toHaveBeenCalled();
  });

  it('два файла подряд и повтор: у каждого запуска свой id и своё окно', async () => {
    const d = desk();
    await d.open();
    await d.open({ name: 'second' });
    await d.open({ retry: true });
    expect(new Set(d.marks.map(m => m.sessionId)).size).toBe(3);
    expect(d.marks.map(m => m.attach.mock.calls[0][0])).toEqual(d.windows.map(w => w.id));
  });
});

describe('openInboxSession: the old launchInbox is unchanged', () => {
  const REQ = { file: 'files/incoming-telegram/a.md', name: 'tg-a', cwd: '/vault', script: '.scripts/telegram-incoming' };

  it('a script request uses launchInbox and the three positional slots, even if launchInboxSpec is set', async () => {
    const { spawned } = await run(REQ);
    expect(spawned[0].args.at(-1)).toBe(`exec $SHELL -ic 'cd -- "$1" && exec "$2" "$3" "$4"' claude-wt '/vault' '.scripts/telegram-incoming' 'files/incoming-telegram/a.md' 'tg-a'`);
  });

  it('spec fields passed next to a script are ignored', async () => {
    const { spawned } = await run({ ...REQ, skill: 'x', once: true });
    expect(spawned[0].args.at(-1)).not.toContain('claude-wt inbox open');
  });

  it('an empty launchInbox still refuses with the old text', async () => {
    const { res } = await run(REQ, { cfg: mergeClaudeWtConfig({ launchInboxSpec: cfg.launchInboxSpec }) });
    expect(res).toEqual({ ok: false, reason: 'claudeWt.launchInbox.args is empty' });
  });
});

describe('planWtLaunch: {specB64}', () => {
  it('substitutes as is, empty when absent, no other placeholder is touched', () => {
    const launch = { args: ['x', "'{specB64}' '{name}'"] };
    expect(planWtLaunch({ launch, vars: { specB64: 'QUJD', name: 'n' } }).args).toEqual(['x', "'QUJD' 'n'"]);
    expect(planWtLaunch({ launch, vars: { name: 'n' } }).args).toEqual(['x', "'' 'n'"]);
  });
});

describe('planWtLaunch: one pass over the template', () => {
  it('a placeholder inside a substituted value stays as written', () => {
    const launch = { args: ["'{file}' '{specB64}'"] };
    expect(planWtLaunch({ launch, vars: { file: 'x{specB64}.md', specB64: 'QUJD' } }).args).toEqual(["'x{specB64}.md' 'QUJD'"]);
    expect(planWtLaunch({ launch: { args: ["'{name}' '{cwd}'"] }, vars: { name: '{cwd}', cwd: '/v' } }).args).toEqual(["'{cwd}' '/v'"]);
  });
});

describe('mergeClaudeWtConfig: telegramInbox', () => {
  it('no default block: telegram is an element of inboxes, nothing is merged for the old key', () => {
    expect(mergeClaudeWtConfig({})).not.toHaveProperty('telegramInbox');
    expect(mergeClaudeWtConfig({}).inboxes).toEqual([]);
    expect(mergeClaudeWtConfig({ inboxes: [{ name: 'telegram' }] }).inboxes).toEqual([{ name: 'telegram' }]);
  });
});

describe('mergeClaudeWtConfig: launchInboxSpec', () => {
  it('has an empty default, its own copy of args', () => {
    const a = mergeClaudeWtConfig({});
    const b = mergeClaudeWtConfig({});
    expect(a.launchInboxSpec).toEqual({ args: [] });
    a.launchInboxSpec.args.push('x');
    expect(b.launchInboxSpec.args).toEqual([]);
  });
});

describe('isInboxSessionLive', () => {
  it('is true when a terminal window with that title exists', () => {
    expect(isInboxSessionLive('a', { findWindow: () => ({ id: 1 }) })).toBe(true);
    expect(isInboxSessionLive('a', { findWindow: () => null })).toBe(false);
  });

  it('свёрнутое окно скрытой сессии с этим именем — живое: повтор второго не откроет', async () => {
    const { findOpenTerminalByTitle } = await vi.importActual('./project.js');
    const minimized = { id: 1, getTitle: () => '✳ a', getBounds: () => ({ x: -32000, y: -32000 }) };
    const findWindow = name => findOpenTerminalByTitle(name, { list: () => [minimized] });
    expect(isInboxSessionLive('a', { findWindow })).toBe(true);
  });
});

describe('openInboxSession: скрытый старт WezTerm', () => {
  it.each([
    ['WezTerm', {}, { detached: true, stdio: 'ignore', windowsHide: true }, 77],
    ['backgroundHiddenStart: false', { backgroundHiddenStart: false }, { detached: true, stdio: 'ignore' }, undefined],
    ['Windows Terminal', { terminal: 'wt' }, { detached: true, stdio: 'ignore' }, undefined],
  ])('%s', async (_, over, options, pid) => {
    const spawnProcess = vi.fn(() => ({ pid: 77, unref() {} }));
    const minimizeNew = vi.fn(async () => 33);
    await run({ ...SPEC_REQ, background: true, markBackground: () => ({ attach() {}, drop() {} }) }, {
      cfg: { ...cfg, terminal: 'wez', terminals: { wez: { command: 'wezterm-gui.exe', args: ['start', '--'] } }, ...over },
      spawnProcess,
      minimizeNew,
      listWindows: () => [],
      activeId: () => 0,
    });
    expect(spawnProcess.mock.calls[0][2]).toEqual(options);
    expect(minimizeNew.mock.calls[0][1].pid).toBe(pid);
  });
});
