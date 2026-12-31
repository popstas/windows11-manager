import { describe, it, expect, vi } from 'vitest';
import { createDashboard } from './index.js';
import { createDock } from '../dock/slots.js';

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

  it('свои contextTokenLevels из streamdock красят кольцо и на доске, и на дашборде', () => {
    const YELLOW = '#dfd94f';
    const sessions = [{
      id: 'a', title: 'alpha', cwd: '/p/alpha', open: true, agentState: 'active',
      agentContextPct: 5, agentContextTokens: 120000, lastActivity: NOW().getTime() / 1000,
    }];
    const winMan = { claudeWtSessions: () => ({ ok: true, sessions }) };
    const stroke = (svg) => svg.match(/(?:path|circle)[^>]*stroke="(#[0-9a-f]{6})"/)[1];
    for (const streamdock of [{ enabled: true, contextTokenLevels: { warn: 100 } }, { enabled: false, contextTokenLevels: { warn: 100 } }]) {
      const config = { streamdock };
      const dash = createDashboard({ winMan, config, log: vi.fn(), host: 'nb', now: NOW });
      expect(stroke(dash.html()), JSON.stringify(streamdock)).toBe(YELLOW);
    }
    const dock = createDock({ winMan, config: { streamdock: { enabled: true, slots: 1, contextTokenLevels: { warn: 100 } } }, log: vi.fn() });
    expect(stroke(dock.svg(1))).toBe(YELLOW);
    // Секции нет — умолчания: 120k тут ещё серые.
    expect(stroke(createDashboard({ winMan, log: vi.fn(), host: 'nb', now: NOW }).html())).toBe('#7d838c');
  });
});

describe('сжатая сессия на странице', () => {
  it('порог берёт из claudeWt.dashboard.compactStaleMinutes', () => {
    const nowSec = NOW().getTime() / 1000;
    const read = () => ({
      ok: true,
      sessions: [{
        id: 'a', title: 'compacted', cwd: '/p/x', open: true, agentState: 'idle',
        lastActivity: nowSec - 20 * 60, agentCompactAt: nowSec - 15 * 60,
      }],
    });
    let minutes = 30;
    const dash = createDashboard({
      winMan: { claudeWtSessions: read, getClaudeWtConfig: () => ({ dashboard: { compactStaleMinutes: minutes } }) },
      log: vi.fn(), host: 'nb', now: NOW,
    });
    expect(dash.html()).not.toContain(' dimmed"');
    minutes = 10;
    expect(dash.html()).toContain(' dimmed"');
  });
});

describe('порог красной карточки на дашборде', () => {
  it('claudeWt.cacheRedMin берётся на каждый запрос', () => {
    const at = NOW().getTime() / 1000 + 1200 - 3595;
    const read = () => ({
      ok: true,
      sessions: [{ id: 'a', title: 'cold', cwd: '/p/x', open: true, agentState: 'idle', lastActivity: at,
        cacheAt: at, cacheOwn: { agentState: 'idle', agentUpdated: at } }],
    });
    let cacheRedMin = 25;
    const dash = createDashboard({
      winMan: { claudeWtSessions: read, getClaudeWtConfig: () => ({ cacheRedMin }) }, log: vi.fn(), host: 'nb', now: NOW,
    });
    expect(dash.html()).toContain('class="s cache"');
    cacheRedMin = 15;
    expect(dash.html()).not.toContain('class="s cache"');
    cacheRedMin = 0;
    expect(dash.html()).not.toContain('class="s cache"');
  });

  it('autoExtendIds гасит красный на дашборде и реагирует на изменение набора', () => {
    const at = NOW().getTime() / 1000 + 600 - 3595;
    const read = () => ({
      ok: true,
      sessions: [
        { id: 's1', title: 'ext', cwd: '/p/x', open: true, agentState: 'review', lastActivity: at,
          cacheAt: at, cacheOwn: { agentState: 'review', agentUpdated: at } },
        { id: 's2', title: 'cold', cwd: '/p/y', open: true, agentState: 'idle', lastActivity: at,
          cacheAt: at, cacheOwn: { agentState: 'idle', agentUpdated: at } },
      ],
    });
    let autoExtend = new Set(['s1']);
    const dash = createDashboard({
      winMan: { claudeWtSessions: read }, log: vi.fn(), host: 'nb', now: NOW,
      autoExtendIds: () => autoExtend,
    });
    const first = dash.html();
    const blockOf = (html, title) => {
      const idx = html.indexOf(`>${title}</div>`);
      return html.slice(html.lastIndexOf('<div class="s ', idx), idx);
    };
    expect(blockOf(first, 'ext')).not.toContain('class="s cache"');
    expect(blockOf(first, 'cold')).toContain('class="s cache"');

    autoExtend = new Set();
    expect(blockOf(dash.html(), 'ext')).toContain('class="s cache"');
  });
});

describe('snoozed на дашборде', () => {
  it('snoozed head прячется со всем деревом, остальные на месте', () => {
    const s = (id, headId = null) => ({ id, title: `t-${id}`, cwd: `/p/${id}`, open: true, headId, agentState: 'question' });
    // `gone` — snoozed head без окна: его ребёнок стоит корнем, но тоже прячется.
    let snoozed = new Set(['h', 'gone']);
    const dash = createDashboard({
      winMan: { claudeWtSessions: () => ({ ok: true, sessions: [s('h'), s('c', 'h'), s('k', 'c'), s('x'), s('o', 'gone')] }) },
      log: vi.fn(), host: 'nb', now: NOW, snoozedIds: () => snoozed,
    });
    const shown = () => ['h', 'c', 'k', 'x', 'o'].filter((id) => dash.html().includes(`>t-${id}<`) || dash.html().includes(`>${id}<`));
    expect(shown()).toEqual(['x']);
    snoozed = new Set();
    expect(shown()).toEqual(['h', 'c', 'k', 'x', 'o']);
  });

  it('внук snoozed head прячется и без окна у промежуточного родителя', () => {
    const s = (id, headId = null) => ({ id, title: `t-${id}`, cwd: `/p/${id}`, open: true, headId, agentState: 'idle' });
    // `c` закрыт: в списке открытых его нет, связь `c -> h` есть только в `heads`.
    const dash = createDashboard({
      winMan: {
        claudeWtSessions: () => ({
          ok: true, sessions: [s('k', 'c'), s('g', 'k'), s('x')], heads: { c: 'h', k: 'c', g: 'k', x: 'y', y: 'x' },
        }),
      },
      log: vi.fn(), host: 'nb', now: NOW, snoozedIds: () => new Set(['h']),
    });
    const html = dash.html();
    expect(html).not.toContain('t-k');
    expect(html).not.toContain('t-g');
    expect(html).toContain('t-x');
  });

  it('отложенная закрытая head не прячет живых детей и внуков', () => {
    const s = (id, headId) => ({ id, title: `t-${id}`, cwd: `/p/${id}`, open: true, headId, agentState: 'idle' });
    const dash = createDashboard({
      winMan: {
        claudeWtSessions: () => ({
          ok: true, sessions: [s('k', 'h'), s('g', 'k')], heads: { k: 'h', g: 'k' }, closed: new Set(['h']),
        }),
      },
      log: vi.fn(), host: 'nb', now: NOW, snoozedIds: () => new Set(['h']),
    });
    expect(dash.html()).toContain('t-k');
    expect(dash.html()).toContain('t-g');
  });
});
