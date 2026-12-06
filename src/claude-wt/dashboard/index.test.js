import { describe, it, expect, vi } from 'vitest';
import { createDashboard } from './index.js';

const NOW = () => new Date(2026, 11, 2, 9, 5, 7);
const make = (claudeWtSessions, log = vi.fn()) => createDashboard({
  winMan: { claudeWtSessions }, log, host: 'nb', now: NOW,
});

describe('createDashboard', () => {
  it('читает только живые сессии и рисует дерево', () => {
    const read = vi.fn(() => ({
      ok: true,
      sessions: [
        { id: 'h', title: 'proj-head', cwd: '/p/proj', open: true, headId: null, agentState: 'active' },
        { id: 'k', title: 'kid', cwd: '/p/proj', open: true, headId: 'h', agentState: 'idle' },
      ],
    }));
    const html = make(read).html();
    expect(read).toHaveBeenCalledWith({ openOnly: true });
    expect(html).toContain('>proj</div>');
    expect(html.indexOf('>kid</div>')).toBeGreaterThan(html.indexOf('<div class="kids">'));
    expect(html).toContain('nb · обновлено 09:05:07');
  });

  it('ok: false — страница с причиной', () => {
    const log = vi.fn();
    const html = make(() => ({ ok: false, reason: 'claudeWt <disabled>' }), log).html();
    expect(html).toContain('claudeWt &lt;disabled&gt;');
    expect(html).toContain('<meta http-equiv="refresh" content="10">');
    expect(log).toHaveBeenCalled();
  });

  it('исключение — страница с причиной, наружу не летит', () => {
    const html = make(() => { throw new Error('V: недоступен'); }).html();
    expect(html).toContain('V: недоступен');
    expect(html).toContain('<meta http-equiv="refresh" content="10">');
  });

  it('порог берёт из claudeWt.dashboard.staleHours на каждый запрос', () => {
    const nowSec = NOW().getTime() / 1000;
    const read = () => ({
      ok: true,
      sessions: [{ id: 'a', title: 'quiet', cwd: '/p/x', open: true, agentState: 'idle', lastActivity: nowSec - 3 * 3600 }],
    });
    let hours = 4;
    const dash = createDashboard({
      winMan: { claudeWtSessions: read, getClaudeWtConfig: () => ({ dashboard: { staleHours: hours } }) },
      log: vi.fn(), host: 'nb', now: NOW,
    });
    expect(dash.html()).not.toContain(' dimmed"');
    hours = 2;
    expect(dash.html()).toContain(' dimmed"');
  });

  it('без getClaudeWtConfig — умолчание 2 часа', () => {
    const nowSec = NOW().getTime() / 1000;
    const html = make(() => ({
      ok: true,
      sessions: [{ id: 'a', title: 'quiet', cwd: '/p/x', open: true, agentState: 'idle', lastActivity: nowSec - 2 * 3600 }],
    })).html();
    expect(html).toContain(' dimmed"');
  });
});
