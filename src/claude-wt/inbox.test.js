import { describe, it, expect, vi } from 'vitest';

// project.js тянет за собой нативный модуль окон — здесь он не нужен.
vi.mock('./project.js', () => ({ focusSpawnedWindow: vi.fn() }));
vi.mock('./index.js', () => ({ getClaudeWtConfig: vi.fn() }));

const { openInboxSession } = await import('./inbox.js');
const { mergeClaudeWtConfig } = await import('./daemon-helpers.js');

// Шаблон из config.example.yaml: тот же приём, что у launchNew, — cd внутри
// интерактивного шелла, всё остальное позиционными аргументами.
const REMOTE = `exec $SHELL -ic 'cd -- "$1" && exec "$2" "$3" "$4"' claude-wt '{cwd}' '{script}' '{file}' '{name}'`;

const cfg = mergeClaudeWtConfig({
  launchInbox: { args: ['ssh', '-A', 'popstas@pc-virt.popstas.pro', '-t', REMOTE] },
  projects: [{ name: 'ExpertizeMe', cwd: '/vault', profiles: { wt: 'Expertize' } }],
});

const REQ = {
  file: 'files/incoming-telegram/2026-11-05-msg.md',
  name: 'tg-2026-11-05-msg',
  cwd: '/vault',
  script: '.scripts/telegram-incoming',
};

function run(req = REQ, over = {}) {
  const spawned = [];
  const spawnProcess = vi.fn((command, args) => {
    spawned.push({ command, args });
    return { unref() {} };
  });
  const focusByTitle = vi.fn().mockResolvedValue(true);
  return openInboxSession(req, { cfg, spawnProcess, focusByTitle, mark: () => {}, ...over })
    .then(res => ({ res, spawned, focusByTitle }));
}

describe('openInboxSession', () => {
  it('builds wt -> ssh argv with the project profile and positional args', async () => {
    const { res, spawned, focusByTitle } = await run();
    expect(res).toEqual({ ok: true, action: 'spawn', sessionName: 'tg-2026-11-05-msg', focused: true });
    expect(spawned).toEqual([{
      command: 'wt.exe',
      args: [
        '-w', '-1', '-p', 'Expertize',
        'ssh', '-A', 'popstas@pc-virt.popstas.pro', '-t',
        `exec $SHELL -ic 'cd -- "$1" && exec "$2" "$3" "$4"' claude-wt '/vault' '.scripts/telegram-incoming' 'files/incoming-telegram/2026-11-05-msg.md' 'tg-2026-11-05-msg'`,
      ],
    }]);
    expect(focusByTitle).toHaveBeenCalledWith('tg-2026-11-05-msg', expect.any(Object));
  });

  it('keeps every value inside its own single-quoted word', async () => {
    const { spawned } = await run({ ...REQ, file: "files/x/it's.md", name: "tg-it's" });
    const remote = spawned[0].args.at(-1);
    expect(remote).toContain(`'files/x/it'\\''s.md' 'tg-it'\\''s'`);
  });

  it('refuses an empty launchInbox instead of spawning a bare terminal', async () => {
    const { res, spawned } = await run(REQ, { cfg: mergeClaudeWtConfig({}) });
    expect(res).toEqual({ ok: false, reason: 'claudeWt.launchInbox.args is empty' });
    expect(spawned).toEqual([]);
  });

  it('requires all four values', async () => {
    const { res, spawned } = await run({ ...REQ, script: '' });
    expect(res.ok).toBe(false);
    expect(spawned).toEqual([]);
  });

  it('background: true — окно без фокуса', async () => {
    const { focusByTitle } = await run({ ...REQ, background: true });
    expect(focusByTitle).toHaveBeenCalledWith('tg-2026-11-05-msg', expect.objectContaining({ raise: false }));
  });

  it('a window that never showed up is ok but not focused', async () => {
    const { res } = await run(REQ, { focusByTitle: vi.fn().mockResolvedValue(false) });
    expect(res).toMatchObject({ ok: true, focused: false });
  });
});

describe('openInboxSession: окно входящего переподключается', () => {
  const SPEC_REMOTE = `claude-wt inbox open --spec '{specB64}'`;
  const wezCfg = mergeClaudeWtConfig({
    terminal: 'wez',
    terminals: { wez: { command: 'wezterm-gui.exe', args: ['start', '--'], reconnect: true } },
    launch: { args: ['ssh', '-t', 'pc-virt', 'ccfzf --session {id} --kiosk'] },
    launchInboxSpec: { args: ['ssh', '-t', 'pc-virt', SPEC_REMOTE] },
    launchInbox: { args: ['ssh', '-t', 'pc-virt', `'{script}' '{file}' '{name}'`] },
  });
  const specOf = (args) => {
    const b64 = args.join(' ').split("--spec '")[1].split("'")[0];
    return JSON.parse(Buffer.from(b64, 'base64').toString('utf8'));
  };
  const SKILL_REQ = { file: 'in/a.md', name: 'tg-a', cwd: '/vault', skill: 'analyze', inbox: 'telegram' };

  it('без background: обёртка с повтором того же id, что в spec', async () => {
    const { spawned } = await run(SKILL_REQ, { cfg: wezCfg });
    const { args } = spawned[0];
    const at = args.indexOf('--retry');
    expect(at).toBeGreaterThan(0);
    const retry = JSON.parse(Buffer.from(args[at + 1], 'base64').toString('utf8'));
    const { sessionId } = specOf(args);
    expect(sessionId).toMatch(/^[0-9a-f-]{36}$/);
    expect(retry.at(-1)).toBe(`ccfzf --session ${sessionId} --kiosk`);
  });

  it('background без отметчика: окно видно, id и обёртка на месте', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { spawned, focusByTitle } = await run({ ...SKILL_REQ, background: true }, { cfg: wezCfg, listWindows: () => [] });
    expect(focusByTitle).toHaveBeenCalled();
    expect(spawned[0].args).toContain('--retry');
    expect(specOf(spawned[0].args).sessionId).toBeTruthy();
    warn.mockRestore();
  });

  it('launchInbox со скриптом — как раньше, без обёртки', async () => {
    const { spawned } = await run(REQ, { cfg: wezCfg });
    expect(spawned[0].args).toEqual([
      'start', '--', 'ssh', '-t', 'pc-virt', `'.scripts/telegram-incoming' '${REQ.file}' '${REQ.name}'`,
    ]);
  });
});
