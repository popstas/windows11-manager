import { EventEmitter } from 'node:events';
import { describe, it, expect, vi } from 'vitest';
import { openConfig, hasAssociation } from './open-config.js';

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

const yes = async () => true;
const no = async () => false;

describe('openConfig', () => {
  it('открывает путь, который назвал менеджер, системной ассоциацией и без шелла', async () => {
    const resolve = vi.fn(() => FILE);
    const { spawnProcess, child } = fakeSpawn();

    await expect(openConfig({ resolve, spawnProcess, platform: 'win32', associated: yes })).resolves.toEqual({ method: 'associated', path: FILE });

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
    await openConfig({ resolve: () => tricky, spawnProcess, platform: 'win32', associated: yes });
    expect(spawnProcess.mock.calls[0][1]).toEqual(['url.dll,FileProtocolHandler', tricky]);
  });

  it('конфига нет нигде — отказ с местами поиска, процесс не запускается', async () => {
    const { spawnProcess } = fakeSpawn();
    await expect(openConfig({ resolve: () => '', spawnProcess, platform: 'win32', associated: yes })).rejects.toThrow();
    expect(spawnProcess).not.toHaveBeenCalled();
  });

  it('процесс не стартовал — отказ с путём в тексте', async () => {
    const { spawnProcess } = fakeSpawn('error', new Error('spawn rundll32.exe ENOENT'));
    await expect(openConfig({ resolve: () => FILE, spawnProcess, platform: 'win32', associated: yes }))
      .rejects.toThrow(/windows11-manager\.config\.yaml: spawn rundll32\.exe ENOENT/);
  });

  it('нет ассоциации — notepad.exe с путём аргументом, без шелла', async () => {
    const { spawnProcess } = fakeSpawn();
    await expect(openConfig({ resolve: () => FILE, spawnProcess, platform: 'win32', associated: no }))
      .resolves.toEqual({ method: 'notepad', path: FILE });
    const [command, args, options] = spawnProcess.mock.calls[0];
    expect(command).toBe('notepad.exe');
    expect(args).toEqual([FILE]);
    expect(options.shell).toBeUndefined();
  });

  it('ассоциацию спрашивают про расширение файла в нижнем регистре', async () => {
    const associated = vi.fn(async () => true);
    await openConfig({ resolve: () => String.raw`C:\x\Config.YAML`, spawnProcess: fakeSpawn().spawnProcess, platform: 'win32', associated });
    expect(associated).toHaveBeenCalledWith('.yaml');
  });

  it('dry-run называет способ и ничего не запускает', async () => {
    const { spawnProcess } = fakeSpawn();
    await expect(openConfig({ resolve: () => FILE, spawnProcess, platform: 'win32', associated: no, dryRun: true }))
      .resolves.toEqual({ method: 'notepad', path: FILE });
    await expect(openConfig({ resolve: () => FILE, spawnProcess, platform: 'win32', associated: yes, dryRun: true }))
      .resolves.toEqual({ method: 'associated', path: FILE });
    expect(spawnProcess).not.toHaveBeenCalled();
  });

  it('notepad не стартовал — отказ с путём в тексте', async () => {
    const { spawnProcess } = fakeSpawn('error', new Error('spawn notepad.exe ENOENT'));
    await expect(openConfig({ resolve: () => FILE, spawnProcess, platform: 'win32', associated: no }))
      .rejects.toThrow(/windows11-manager\.config\.yaml: spawn notepad\.exe ENOENT/);
  });

  it('не Windows — отказ, процесс не запускается', async () => {
    const { spawnProcess } = fakeSpawn();
    await expect(openConfig({ resolve: () => FILE, spawnProcess, platform: 'linux' })).rejects.toThrow(/только Windows/);
    expect(spawnProcess).not.toHaveBeenCalled();
  });
});

describe('hasAssociation', () => {
  const userChoice = '\r\n    ProgId    REG_SZ    Applications\\code.exe\r\n';
  const classDefault = '\r\n(Default)    REG_SZ    yamlfile\r\n';
  const notSet = '\r\n(Default)    REG_SZ    (value not set)\r\n';
  const notSetRu = '\r\n(По умолчанию)    REG_SZ    (значение не присвоено)\r\n';
  /** `reg query`: ключ UserChoice → userChoiceOut, класс HKCR → classOut. */
  const fakeQuery = (userChoiceOut, classOut) => vi.fn(async ([key]) => (key.startsWith('HKCU') ? userChoiceOut : classOut));

  it('выбор человека (UserChoice) — ассоциация есть, класс не спрашивается', async () => {
    const query = fakeQuery(userChoice, '');
    expect(await hasAssociation('.yaml', { query })).toBe(true);
    expect(query).toHaveBeenCalledTimes(1);
    expect(query.mock.calls[0][0]).toEqual([String.raw`HKCU\Software\Microsoft\Windows\CurrentVersion\Explorer\FileExts\.yaml\UserChoice`, '/v', 'ProgId']);
  });

  it('умолчание класса HKCR — ассоциация есть', async () => {
    const query = fakeQuery('', classDefault);
    expect(await hasAssociation('.yaml', { query })).toBe(true);
    expect(query.mock.calls[1][0]).toEqual([String.raw`HKCR\.yaml`, '/ve']);
  });

  it('ключей нет, либо умолчание без значения (любой язык) — ассоциации нет', async () => {
    expect(await hasAssociation('.yaml', { query: fakeQuery('', '') })).toBe(false);
    expect(await hasAssociation('.yaml', { query: fakeQuery('', notSet) })).toBe(false);
    expect(await hasAssociation('.yaml', { query: fakeQuery('', notSetRu) })).toBe(false);
  });
});
