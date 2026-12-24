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
});
