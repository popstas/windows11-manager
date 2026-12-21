import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { expect, it, vi } from 'vitest';
import { startHttpServer } from '../http-server.js';
import { createRouter } from './router.js';
import { taskbarHideCommands } from './taskbar-hide-commands.js';

it.each([
  { stale: false, status: 500, message: 'cannot unlink fixture' },
  { stale: true, status: 200, message: 'stale release' },
])('real taskbar-release CLI rejects HTTP $status with $message', async ({ stale, status, message }) => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'taskbar-release-'));
  const release = vi.fn(() => 2);
  const log = vi.fn();
  const router = createRouter(taskbarHideCommands({
    service: { startedAt: stale ? Number.MAX_SAFE_INTEGER : 0, release }, log,
    bellMail: { stop: async () => { throw new Error('cannot unlink fixture'); } },
  }));
  const server = startHttpServer({ port: 0, router, log });
  try {
    await once(server, 'listening');
    const { port } = server.address();
    await fs.writeFile(path.join(home, 'windows11-manager.config.yaml'), 'httpPort: ' + port);
    const response = await fetch('http://127.0.0.1:' + port + '/claude-wt/taskbar-release', {
      method: 'POST', body: JSON.stringify({ startedAt: Date.now() }),
    });
    expect(response.status).toBe(status);
    const body = await response.json();
    if (stale) expect(body).toMatchObject({ ok: false });
    expect(body.error ?? body.reason).toContain(message);
    const cli = fileURLToPath(new URL('../index.js', import.meta.url));
    const result = await promisify(execFile)(process.execPath, [cli, 'claude-wt', 'taskbar-release'], {
      cwd: home, env: { ...process.env, HOME: home, USERPROFILE: home, APPDATA: home, XDG_CONFIG_HOME: home },
      timeout: 4000,
    }).catch(error => error);
    expect(release).toHaveBeenCalledTimes(stale ? 0 : 2);
    expect(result.code).toBe(1);
    expect(result.stdout).toContain(message);
  } finally {
    server.close();
    await fs.rm(home, { recursive: true, force: true });
  }
});

it('returns buttons directly on unreachable service but only show-all exits zero', async () => {
  // Run the unchanged CLI with a fixture window adapter. Port zero cannot
  // address a running service. The repo parent supplies commander.
  const home = await fs.mkdtemp(path.join(fileURLToPath(new URL('../../', import.meta.url)), '.taskbar-cli-'));
  try {
    await fs.copyFile(new URL('../index.js', import.meta.url), path.join(home, 'index.js'));
    await fs.mkdir(path.join(home, 'lib'));
    await fs.mkdir(path.join(home, 'mqtt'));
    await fs.writeFile(path.join(home, 'config.js'), 'export const getConfig = () => ({ httpPort: 0 });');
    await fs.writeFile(path.join(home, 'lib/index.js'), `
      export function watchAppliedLayouts() {}
      export const hasTabControl = () => true;
      export const getVisibleWindowIds = () => [42];
      export const getWindowById = () => ({ getTitle: () => 'fixture' });
      export const isTerminalWindow = () => true;
      export const addTab = id => id === 42;
    `);
    for (const name of ['shutdown', 'taskbar-hide']) {
      const source = new URL('../mqtt/' + name + '.js', import.meta.url).href;
      await fs.writeFile(path.join(home, 'mqtt', name + '.js'), 'export * from ' + JSON.stringify(source));
    }
    for (const command of ['taskbar-show-all', 'taskbar-release']) {
      const result = await promisify(execFile)(process.execPath, ['index.js', 'claude-wt', command], {
        cwd: home, env: { ...process.env, HOME: home, USERPROFILE: home, APPDATA: home, XDG_CONFIG_HOME: home },
        timeout: 4000,
      }).catch(error => error);
      expect(result.stderr).toContain('service is not reachable on port 0');
      expect(result.stdout).toContain('AddTab on 1 terminal window');
      expect(result.code ?? 0).toBe(command === 'taskbar-release' ? 1 : 0);
    }
  } finally {
    await fs.rm(home, { recursive: true, force: true });
  }
});
