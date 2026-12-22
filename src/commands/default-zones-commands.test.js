import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

/**
 * `readDefaultZonesText`/`writeDefaultZonesText` ходят в module-level `configPath`
 * `config.js` (тот же приём, что в `config.test.js`): cwd подставного каталога
 * — четвёртый кандидат поиска, `HOME`/`XDG_CONFIG_HOME` уводятся в пустой
 * каталог, чтобы кандидаты 1–3 не попали в настоящий конфиг машины, на которой
 * идут тесты, а модуль поднимается заново через `vi.resetModules()` после
 * того, как файл уже на месте.
 */
const CONFIG_NAME = 'windows11-manager.config.yaml';

let dir;
let cwdBefore;
let envBefore;
let home;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'w11m-default-zones-'));
  cwdBefore = process.cwd();
  envBefore = { HOME: process.env.HOME, XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME };
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'w11m-default-zones-home-'));
  process.env.HOME = home;
  process.env.XDG_CONFIG_HOME = path.join(home, '.config');
  process.chdir(dir);
});

afterEach(() => {
  process.chdir(cwdBefore);
  for (const [key, value] of Object.entries(envBefore)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  fs.rmSync(home, { recursive: true, force: true });
  fs.rmSync(dir, { recursive: true, force: true });
  vi.restoreAllMocks();
});

function write(text) {
  fs.writeFileSync(path.join(dir, CONFIG_NAME), text, 'utf8');
}

function read() {
  return fs.readFileSync(path.join(dir, CONFIG_NAME), 'utf8');
}

async function loadModule() {
  vi.resetModules();
  return import('./default-zones-commands.js');
}

const BASE = [
  '# живой конфиг',
  'claudeWt:',
  '  enabled: true # рубильник',
  '  tileZones:',
  '    - { monitor: 1, position: 6 }',
  'store:',
  '  path: x',
  '',
].join('\n');
const LINE = 'defaultZones: [{ monitor: 1, position: 1 }, { monitor: 2, position: 3 }, { monitor: 3, position: 1 }]';

describe('default-zones', () => {
  it('set пишет одну строку, остальной файл байт в байт; get читает', async () => {
    write(BASE);
    const mod = await loadModule();
    mod.writeDefaultZonesText('1,1\n2,3\n3,1');
    expect(read()).toBe(BASE.replace('6 }\n', `6 }\n  ${LINE}\n`));
    expect((await loadModule()).readDefaultZonesText()).toBe('1,1\n2,3\n3,1');
  });

  it('CRLF цел, повторная запись заменяет значение', async () => {
    const crlf = BASE.replace(/\n/g, '\r\n');
    write(crlf);
    const mod = await loadModule();
    mod.writeDefaultZonesText('1,1');
    mod.writeDefaultZonesText('1,1\r\n2,3\r\n3,1');
    expect(read()).toBe(crlf.replace('6 }\r\n', `6 }\r\n  ${LINE}\r\n`));
  });

  it('пустой текст убирает ключ, в том числе записанный блоком', async () => {
    write(BASE.replace('store:', '  defaultZones:\n    - { monitor: 1, position: 1 }\n    - { monitor: 2, position: 3 }\nstore:'));
    (await loadModule()).writeDefaultZonesText('');
    expect(read()).toBe(BASE);
  });

  it('ключа нет и текст пуст — файл не тронут', async () => {
    write(BASE);
    (await loadModule()).writeDefaultZonesText('\n');
    expect(read()).toBe(BASE);
  });

  it.each(['1,1\n1,2', 'abc', '0,1'])('%j — ошибка, файл не тронут', async (text) => {
    write(BASE);
    const mod = await loadModule();
    expect(() => mod.writeDefaultZonesText(text)).toThrow();
    expect(read()).toBe(BASE);
  });
});
