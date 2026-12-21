import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, expect, vi, afterEach } from 'vitest';

vi.mock('../monitors.js', () => ({ getMons: () => [] }));
const { snapshotTick, resetSnapshotter, listSnapshots } = await import('./snapshotter.js');

describe('snapshotTick', () => {
  let dir;
  afterEach(() => {
    resetSnapshotter();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  // Скрытый запуск: окно свёрнуто с рождения, сессия привязана, слота нет.
  it('сессия без слота не плодит снимки на каждом тике', () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'snap-'));
    const cfg = { snapshots: { enabled: true, path: path.join(dir, 's.json'), debounceMs: 0, keep: 20 } };
    const slots = { a: { titles: ['a'], bounds: { x: 0, y: 0, width: 10, height: 10 } } };
    for (let i = 0; i < 5; i++) snapshotTick({ cfg, slots, openSessionIds: ['a', 'hidden'], nowMs: 1000 + i * 1000 });
    expect(listSnapshots(cfg).map(s => s.sessions.map(x => x.id))).toEqual([['a']]);
  });
});
