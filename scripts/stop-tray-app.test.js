import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';

// The scripts run only on Windows; these guard what would break them silently.
const read = (name) => readFileSync(new URL(name, import.meta.url), 'utf8');

describe('скрипты остановки приложения с треем', () => {
  it.each(['stop-tray-app.ps1', 'desktop-task.ps1', 'watch-windows.ps1', 'tray-icons.ps1'])(
    '%s - только ASCII: PowerShell 5 читает файл без BOM как ANSI',
    (name) => {
      expect(read(name)).toMatch(/^[\x00-\x7f]*$/);
    },
  );

  it('гасит без /T: дерево унесло бы терминалы, запущенные приложением', () => {
    const kill = read('stop-tray-app.ps1').split('\n').filter((line) => /^\s*taskkill\b/.test(line));
    expect(kill).toHaveLength(1);
    expect(kill[0].split('#')[0]).not.toMatch(/\/T\b/);
  });
});
