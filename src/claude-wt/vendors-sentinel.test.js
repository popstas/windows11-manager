import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Сторож таблицы агентов: ветка по имени агента вне `vendors.js` — второй
// источник правды. Нужно различие — это поле записи.
const SRC = fileURLToPath(new URL('..', import.meta.url));
const LITERAL = /['"](codex|agy|codex-choices)['"]/;
const COMMENT = /^(\/\/|\*|\/\*)/;

const sources = () => readdirSync(SRC, { recursive: true })
  .map((f) => f.split(path.sep).join('/'))
  .filter((f) => f.endsWith('.js') && !f.endsWith('.test.js')
    && !f.split('/').includes('fixtures') && f !== 'claude-wt/vendors.js');

describe('сторож литералов агентов', () => {
  it('вне vendors.js нет литералов агентов', () => {
    const files = sources();
    expect(files.length).toBeGreaterThan(50);
    const violations = [];
    for (const file of files) {
      readFileSync(path.join(SRC, file), 'utf8').split('\n').forEach((line, i) => {
        const code = line.trim();
        if (!COMMENT.test(code) && LITERAL.test(code)) violations.push(`${file}:${i + 1}`);
      });
    }
    expect(violations).toEqual([]);
  });
});
