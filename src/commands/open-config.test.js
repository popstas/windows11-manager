import { EventEmitter } from 'node:events';
import { describe, it, expect, vi } from 'vitest';
import { openConfig } from './open-config.js';

const FILE = String.raw`C:\Users\popstas\AppData\Roaming\windows-mqtt\windows11-manager.config.yaml`;

/** Процесс-двойник: `spawn` шлёт событие сразу после создания, как настоящий. */
function fakeSpawn(event = 'spawn', arg) {
  const child = Object.assign(new EventEmitter(), { unref: vi.fn() });
  const spawnProcess = vi.fn(() => {
    queueMicrotask(() => child.emit(event, arg));
    return child;
  });
  return { spawnProcess, child };
}

describe('openConfig', () => {
  it('открывает путь, который назвал менеджер, системной ассоциацией и без шелла', async () => {
    const resolve = vi.fn(() => FILE);
    const { spawnProcess, child } = fakeSpawn();

    await expect(openConfig({ resolve, spawnProcess, platform: 'win32' })).resolves.toBe(FILE);

    expect(resolve).toHaveBeenCalledOnce();
    expect(spawnProcess).toHaveBeenCalledOnce();
    const [command, args, options] = spawnProcess.mock.calls[0];
    expect(command).toBe('rundll32.exe');
    expect(args).toEqual(['url.dll,FileProtocolHandler', FILE]);
    expect(options).toMatchObject({ detached: true, stdio: 'ignore' });
    expect(options.shell).toBeUndefined();
    expect(child.unref).toHaveBeenCalled();
  });

  it('путь с & и % уходит одним аргументом, не склеивается в строку', async () => {
    const tricky = String.raw`C:\a & b\%PATH%\"x".yaml`;
    const { spawnProcess } = fakeSpawn();
    await openConfig({ resolve: () => tricky, spawnProcess, platform: 'win32' });
    expect(spawnProcess.mock.calls[0][1]).toEqual(['url.dll,FileProtocolHandler', tricky]);
  });

  it('конфига нет нигде — отказ с местами поиска, процесс не запускается', async () => {
    const { spawnProcess } = fakeSpawn();
    await expect(openConfig({ resolve: () => '', spawnProcess, platform: 'win32' })).rejects.toThrow();
    expect(spawnProcess).not.toHaveBeenCalled();
  });

  it('процесс не стартовал — отказ с путём в тексте', async () => {
    const { spawnProcess } = fakeSpawn('error', new Error('spawn rundll32.exe ENOENT'));
    await expect(openConfig({ resolve: () => FILE, spawnProcess, platform: 'win32' }))
      .rejects.toThrow(/windows11-manager\.config\.yaml: spawn rundll32\.exe ENOENT/);
  });

  it('не Windows — отказ, процесс не запускается', async () => {
    const { spawnProcess } = fakeSpawn();
    await expect(openConfig({ resolve: () => FILE, spawnProcess, platform: 'linux' })).rejects.toThrow(/только Windows/);
    expect(spawnProcess).not.toHaveBeenCalled();
  });
});
