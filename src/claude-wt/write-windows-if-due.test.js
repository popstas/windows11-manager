import { describe, it, expect, beforeEach, vi } from 'vitest';

const writes = vi.hoisted(() => ({ fail: false, calls: [] }));
vi.mock('../config.js', () => ({ getConfig: () => ({ claudeWt: {} }) }));
vi.mock('./windows-file.js', async (importOriginal) => ({
  ...(await importOriginal()),
  writeWindowsFile: (file, payload) => {
    if (writes.fail) throw new Error('V: недоступен');
    writes.calls.push([file, payload.lastInputAt]);
  },
}));

const load = () => import('./index.js');
const due = (mod, target, input, nowMs) =>
  mod.writeWindowsIfDue(target, () => `${target}.json`, { lastInputAt: input }, 'fp', nowMs, 'test write');

describe('writeWindowsIfDue и отметка ввода', () => {
  beforeEach(() => {
    writes.fail = false;
    writes.calls = [];
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  it('вернувшийся за комп пишет сразу, не дожидаясь сердцебиения; адреса раздельно', async () => {
    vi.resetModules();
    const mod = await load();
    due(mod, 'remote', 5000, 1000);
    due(mod, 'local', 5000, 1000);
    writes.calls = [];
    due(mod, 'remote', 5029, 2000);
    expect(writes.calls, 'на 29 с - тихо').toEqual([]);
    due(mod, 'remote', 5030, 3000);
    expect(writes.calls).toEqual([['remote.json', 5030]]);
    // Местная копия свою отметку не обновляла: 5030 для неё тоже обогнал.
    due(mod, 'local', 5030, 3000);
    expect(writes.calls).toEqual([['remote.json', 5030], ['local.json', 5030]]);
  });

  it('после неудачной записи отметка прежняя, следующий такт пишет снова', async () => {
    vi.resetModules();
    const mod = await load();
    due(mod, 'remote', 5000, 1000);
    writes.calls = [];
    writes.fail = true;
    due(mod, 'remote', 5030, 2000);
    writes.fail = false;
    due(mod, 'remote', 5030, 3000);
    expect(writes.calls).toEqual([['remote.json', 5030]]);
  });

  it('без отметки решает сердцебиение', async () => {
    vi.resetModules();
    const mod = await load();
    due(mod, 'remote', undefined, 1000);
    writes.calls = [];
    due(mod, 'remote', 9999, 2000);
    expect(writes.calls, 'опубликованной отметки нет - правило молчит').toEqual([]);
    due(mod, 'remote', undefined, 40_000);
    expect(writes.calls).toHaveLength(1);
  });
});
