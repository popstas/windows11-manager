import { execFile } from 'node:child_process';
import { describe, it, expect, vi } from 'vitest';

// Нативный модуль окон и чтение дампа здесь не нужны: всё приходит через deps.
vi.mock('./index.js', () => ({ getClaudeWtConfig: vi.fn() }));
vi.mock('./sessions.js', () => ({ loadLiveTitlesFor: vi.fn() }));

const { nameSshArgs, suggestSessionName } = await import('./session-title.js');

const HOST = 'popstas@pc-virt.popstas.pro';
const cfg = { launchNew: { args: ['ssh', '-A', HOST, '-t', "exec $SHELL -ic 'claude -n \"$2\"'"] } };
const TASK = 'Проверить "подписку"; $(rm -rf ~)';

/** execFile-подделка: отдаёт заданный исход и помнит argv и stdin. */
function fakeRun({ err = null, stdout = '', stderr = '' } = {}) {
  const stdin = { on: vi.fn(), end: vi.fn() };
  const run = vi.fn((cmd, args, opts, done) => {
    queueMicrotask(() => done(err, stdout, stderr));
    return { stdin };
  });
  return { run, stdin };
}
const deps = (fake, live = []) => ({ cfg, run: fake.run, liveTitles: () => new Set(live) });

describe('nameSshArgs', () => {
  it('тот же хост и опции, что у окна, без -t', () => {
    expect(nameSshArgs(cfg, false)).toEqual(['-o', 'BatchMode=yes', '-A', HOST, 'ccfzf --session-name']);
    expect(nameSshArgs(cfg, true).at(-1)).toBe('ccfzf --session-name head');
  });

  it('старая форма с терминалом перед ssh', () => {
    const old = { launchNew: { command: 'wt.exe', args: ['-w', '-1', 'ssh', HOST, '-t', 'x'] } };
    expect(nameSshArgs(old, false)).toEqual(['-o', 'BatchMode=yes', HOST, 'ccfzf --session-name']);
  });

  it('без ssh в шаблоне - null', () => {
    expect(nameSshArgs({ launchNew: { args: [] } }, false)).toBeNull();
    expect(nameSshArgs({}, false)).toBeNull();
  });
});

describe('suggestSessionName', () => {
  it('имя из ответа; текст задачи только в stdin', async () => {
    const fake = fakeRun({ stdout: '{"name": "krisp-check"}\n' });
    expect(await suggestSessionName(TASK, false, deps(fake))).toBe('krisp-check');
    expect(fake.stdin.end).toHaveBeenCalledWith(TASK);
    expect(JSON.stringify(fake.run.mock.calls[0][1])).not.toContain('подписку');
    expect(fake.run.mock.calls[0][2]).toMatchObject({ timeout: 3000 });
  });

  it('живая тёзка - суффикс; второе такое же имя подряд - следующий', async () => {
    const fake = fakeRun({ stdout: '{"name": "twin-head"}' });
    expect(await suggestSessionName('t', true, deps(fake, ['twin-head']))).toBe('twin-head-2');
    expect(await suggestSessionName('t', true, deps(fake, ['twin-head']))).toBe('twin-head-3');
  });

  it.each([
    ['таймаут', { err: Object.assign(new Error('killed'), { killed: true }) }],
    ['отказ ssh', { err: new Error('exit 255'), stderr: 'Permission denied' }],
    ['пустой ответ', { stdout: '' }],
    ['без имени', { stdout: '{}' }],
    ['имя не для командной строки', { stdout: '{"name": "a; rm"}' }],
  ])('%s - пустое имя', async (_, outcome) => {
    expect(await suggestSessionName('t', false, deps(fakeRun(outcome)))).toBe('');
  });

  it('настоящий процесс, не читающий stdin, не роняет и даёт пусто', async () => {
    const run = (cmd, args, opts, done) => execFile(process.execPath, ['-e', 'process.exit(1)'], opts, done);
    expect(await suggestSessionName('x'.repeat(1 << 20), false, { cfg, run })).toBe('');
  });
});
