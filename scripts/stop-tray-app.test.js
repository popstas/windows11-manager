import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';

// The script runs only on Windows; these guard what would break it silently.
const read = (name) => readFileSync(new URL(name, import.meta.url), 'utf8');

describe('stop-tray-app.ps1', () => {
  it('только ASCII: PowerShell 5 читает файл без BOM как ANSI', () => {
    expect(read('stop-tray-app.ps1')).toMatch(/^[\x00-\x7f]*$/);
  });

  it('гасит без /T: дерево унесло бы терминалы, запущенные приложением', () => {
    const kill = read('stop-tray-app.ps1').split('\n').filter((line) => /^\s*taskkill\b/.test(line));
    expect(kill).toHaveLength(1);
    expect(kill[0].split('#')[0]).not.toMatch(/\/T\b/);
  });

  it('ждёт, пока процесс пропадёт из списка: после Wait-Process exe ещё занят', () => {
    const code = read('stop-tray-app.ps1').split('\n').map((line) => line.split('#')[0]).join('\n');
    expect(code).toContain('while (Get-Process -Id $procs.Id');
    expect(code).not.toMatch(/Wait-Process|HasExited/);
  });
});
