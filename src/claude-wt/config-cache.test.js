// getClaudeWtConfig на настоящем config.js: пока файл не менялся, конфиг не
// копируется и не собирается заново — зовут его на каждое окно в системе.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';

let dir;
let file;
let getConfig;
let getClaudeWtConfig;

const write = (interval, sec) => {
  fs.writeFileSync(file, `claudeWt:\n  interval: ${interval}\n`, 'utf8');
  fs.utimesSync(file, sec, sec);
};

beforeAll(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'w11m-config-cache-'));
  // Путь конфига выбирается при импорте config.js.
  vi.stubEnv('XDG_CONFIG_HOME', dir);
  vi.stubEnv('APPDATA', dir);
  file = path.join(dir, 'windows-mqtt', 'windows11-manager.config.yaml');
  fs.mkdirSync(path.dirname(file));
  write(1500, 1000);
  ({ getConfig } = await import('../config.js'));
  ({ getClaudeWtConfig } = await import('./index.js'));
});

afterAll(() => {
  vi.unstubAllEnvs();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('getClaudeWtConfig', () => {
  it('пока файл не менялся — тот же объект без новой копии', () => {
    const first = getClaudeWtConfig();
    expect(first.interval).toBe(1500);
    const clone = vi.spyOn(globalThis, 'structuredClone');
    expect(getClaudeWtConfig()).toBe(first);
    expect(clone).not.toHaveBeenCalled();
    clone.mockRestore();
  });

  it('getConfig по-прежнему отдаёт копию: запись в неё до кеша не доходит', () => {
    getConfig().claudeWt.interval = 1;
    expect(getConfig().claudeWt.interval).toBe(1500);
    expect(getClaudeWtConfig().interval).toBe(1500);
  });

  it('изменившийся файл подхватывается', () => {
    write(2000, 2000);
    expect(getClaudeWtConfig().interval).toBe(2000);
  });
});
