import { describe, it, expect } from 'vitest';
import { dashboardHtml } from './render.js';
import { BG, BG_CHILDREN, BG_CACHE, MARK_ASKS, MARK_DEPLOY, MARK_DEPLOY_STAND, MARK_SHELL } from '../dock/render.js';

const NOW = new Date(2026, 11, 2, 14, 32, 5);
const sess = (over = {}) => ({
  id: 'a', title: 'smi-parser', cwd: '/p/smi-parser', open: true, agentState: 'idle', ...over,
});
const node = (session, children = []) => ({ session, children });
const page = (roots, opts = {}) => dashboardHtml(roots, { now: NOW, host: 'nb', ...opts });
// Блок сессии от открывающего тега до заголовка.
const blockOf = (html, title) => {
  const at = html.indexOf(`>${title}</div>`);
  return html.slice(html.lastIndexOf('<div class="s ', at), at);
};

describe('dashboardHtml', () => {
  it('фон блока — цвет статуса доски', () => {
    for (const state of ['active', 'question', 'review']) {
      expect(blockOf(page([node(sess({ agentState: state }))]), 'smi-parser'), state).toContain(`background:${BG[state]}`);
    }
    expect(blockOf(page([node(sess({ agentState: 'idle' }))]), 'smi-parser')).toContain(`background:${BG.idle}`);
  });

  it('просмотренный вопрос — серый (решение 1b)', () => {
    const html = page([node(sess({ agentState: 'question', agentSeen: true }))]);
    expect(blockOf(html, 'smi-parser')).toContain(`background:${BG.idle}`);
  });

  it('тихий ход считается просмотренным, как на доске', () => {
    const html = page([node(sess({ agentState: 'review', agentQuiet: true }))]);
    expect(blockOf(html, 'smi-parser')).toContain(`background:${BG.idle}`);
  });

  it('ребёнок непрочитанным не бывает: вопрос и ревью серые, метка ? остаётся', () => {
    const html = page([node(sess({ id: 'h', title: 'head-x', agentState: 'review' }), [
      node(sess({ id: 'c', title: 'kid-review', agentState: 'review' }), [
        node(sess({ id: 'g', title: 'grand-q', agentState: 'question', agentAsks: true })),
      ]),
      node(sess({ id: 'd', title: 'kid-active', agentState: 'active' })),
    ])]);
    expect(blockOf(html, 'head-x')).toContain(`background:${BG.review}`);
    expect(blockOf(html, 'kid-review')).toContain(`background:${BG.idle}`);
    expect(blockOf(html, 'grand-q')).toContain(`background:${BG.idle}`);
    expect(html.slice(html.indexOf('>grand-q</div>'))).toContain(MARK_ASKS.color);
    expect(blockOf(html, 'kid-active')).toContain(`background:${BG.active}`);
  });

  it('idle-родитель с работающими потомками — BG_CHILDREN', () => {
    const html = page([node(sess({ agentChildrenActive: true }))]);
    expect(blockOf(html, 'smi-parser')).toContain(`background:${BG_CHILDREN}`);
    const asking = page([node(sess({ agentChildrenActive: true, agentAsks: true }))]);
    expect(blockOf(asking, 'smi-parser')).toContain(`background:${BG.idle}`);
  });

  it('метка ? важнее >', () => {
    const both = page([node(sess({ agentAsks: true, agentShell: true }))]);
    expect(both).toContain(`fill="${MARK_ASKS.color}"`);
    expect(both).toMatch(/>\?<\/text>/);
    expect(both).not.toContain(MARK_SHELL.color);
    expect(both).not.toContain('&gt;</text>');

    expect(both).not.toContain('stroke="#ffffff"');

    const shell = page([node(sess({ agentShell: true }))]);
    expect(shell).not.toContain('stroke="#ffffff"');
    expect(shell).toContain(`fill="${MARK_SHELL.color}"`);
    expect(shell).toContain('&gt;</text>');
    expect(shell).not.toContain(MARK_ASKS.color);
  });

  it('выкатка — малиновая «↑» у держателя, у соседа её нет', () => {
    const deploy = [{ target: 'nb:windows11-manager', branch: 'feat/x', pr: 104, since: '2026-12-05T10:00:00Z' }];
    const html = page([node(sess({ id: 'h', title: 'holder', agentDeploy: deploy })), node(sess({ id: 'o', title: 'other' }))]);
    const holder = html.slice(html.indexOf('>holder</div>'), html.indexOf('>other</div>'));
    const other = html.slice(html.indexOf('>other</div>'));
    expect(MARK_DEPLOY).toMatchObject({ text: '↑', color: '#c2185b' });
    expect(holder).toContain(`fill="${MARK_DEPLOY.color}"`);
    expect(holder).toContain(`>${MARK_DEPLOY.text}</text>`);
    // Обводка в той же доле кегля, что на доске: 1.2 / 16 от 0.4 · 76.
    expect(holder).toContain('stroke="#ffffff" stroke-width="2.28" stroke-linejoin="round" paint-order="stroke"');
    expect(other).not.toContain(MARK_DEPLOY.color);
    expect(other).not.toContain(`>${MARK_DEPLOY.text}</text>`);
    // Пустой массив — не держит.
    expect(page([node(sess({ agentDeploy: [] }))])).not.toContain(MARK_DEPLOY.color);
  });

  it('захват только стендов — янтарная «↑», с рабочей машиной — малиновая', () => {
    const held = (...targets) => page([node(sess({ agentDeploy: targets.map((target) => ({ target })) }))]);
    const stand = held('minipc:windows11-manager');
    expect(stand).toContain(`fill="${MARK_DEPLOY_STAND.color}"`);
    expect(stand).toContain(`>${MARK_DEPLOY_STAND.text}</text>`);
    expect(stand).not.toContain(MARK_DEPLOY.color);
    expect(held('minipc:windows11-manager', 'nb:windows11-manager')).toContain(`fill="${MARK_DEPLOY.color}"`);
  });

  it('метка ? важнее выкатки, выкатка важнее >', () => {
    const deploy = [{ target: 'nb:ccfzf-picker', branch: 'b', pr: null, since: 's' }];
    const asks = page([node(sess({ agentAsks: true, agentDeploy: deploy }))]);
    expect(asks).toContain(`fill="${MARK_ASKS.color}"`);
    expect(asks).not.toContain(MARK_DEPLOY.color);

    const shell = page([node(sess({ agentShell: true, agentDeploy: deploy }))]);
    expect(shell).toContain(`fill="${MARK_DEPLOY.color}"`);
    expect(shell).toContain(`>${MARK_DEPLOY.text}</text>`);
    expect(shell).not.toContain(MARK_SHELL.color);
    expect(shell).not.toContain('&gt;</text>');
  });

  it('без меток — ни круга метки, ни знака', () => {
    const html = page([node(sess())]);
    expect(html).not.toContain('</text>');
  });

  it('имя без -head', () => {
    const html = page([node(sess({ title: 'agents-dashboard-head' }))]);
    expect(html).toContain('>agents-dashboard</div>');
    expect(html).not.toContain('-head');
  });

  it('имя и проект экранированы', () => {
    const html = page([node(sess({ title: '<b>x&y', cwd: '/p/"a&<i>' }))]);
    expect(html).toContain('&lt;b&gt;x&amp;y');
    expect(html).toContain('&quot;a&amp;&lt;i&gt;');
    expect(html).not.toContain('<b>');
    expect(html).not.toContain('<i>');
  });

  it('пустой cwd — без строки проекта, разметка цела', () => {
    const html = page([node(sess({ cwd: '' }))]);
    expect(html).not.toContain('class="proj"');
    expect(html).toContain('>smi-parser</div>');
  });

  it('ребёнок внутри блока родителя, проект скрыт при совпадении', () => {
    const html = page([node(sess({ id: 'h', title: 'head-x' }), [
      node(sess({ id: 'c', title: 'kid-same' })),
      node(sess({ id: 'd', title: 'kid-other', cwd: '/p/other' })),
    ])]);
    const kids = html.indexOf('<div class="kids">');
    expect(kids).toBeGreaterThan(html.indexOf('>head-x</div>'));
    expect(html.indexOf('>kid-same</div>')).toBeGreaterThan(kids);
    expect(blockOf(html, 'kid-same')).not.toContain('class="proj"');
    expect(blockOf(html, 'kid-other')).toContain('<div class="proj">other</div>');
    expect(blockOf(html, 'head-x')).toContain('<div class="proj">smi-parser</div>');
  });

  it('worktree ребёнка не повторяет проект родителя, -old повторяет', () => {
    const html = page([node(sess({ id: 'h', title: 'wm-head', cwd: '/p/windows11-manager' }), [
      node(sess({ id: 'w', title: 'kid-wt', cwd: '/p/windows11-manager.agents-dashboard' }), [
        node(sess({ id: 'g', title: 'grand-wt', cwd: '/p/windows11-manager.agents-dashboard.x' })),
        node(sess({ id: 'g2', title: 'grand-base', cwd: '/p/windows11-manager' })),
      ]),
      node(sess({ id: 'o', title: 'kid-old', cwd: '/p/windows11-manager-old' })),
    ])]);
    expect(blockOf(html, 'kid-wt')).not.toContain('class="proj"');
    expect(blockOf(html, 'grand-wt')).not.toContain('class="proj"');
    // Внуку сравнение идёт с проектом родителя как есть (worktree), base не начинается с него.
    expect(blockOf(html, 'grand-base')).toContain('<div class="proj">windows11-manager</div>');
    expect(blockOf(html, 'kid-old')).toContain('<div class="proj">windows11-manager-old</div>');
  });

  it('проект — по projectCwd, а не по cwd worktree', () => {
    const html = page([node(sess({
      id: 'h', title: 'root-wt', cwd: '/p/windows11-manager.agents-dashboard', projectCwd: '/p/windows11-manager',
    }), [
      node(sess({ id: 'k', title: 'kid-owned', cwd: '/p/other-wt-name', projectCwd: '/p/windows11-manager' })),
    ])]);
    expect(blockOf(html, 'root-wt')).toContain('<div class="proj">windows11-manager</div>');
    expect(html).not.toContain('agents-dashboard</div>');
    expect(blockOf(html, 'kid-owned')).not.toContain('class="proj"');
  });

  it('пустой проект родителя не совпадает ни с чем', () => {
    const html = page([node(sess({ id: 'h', title: 'nocwd', cwd: '' }), [
      node(sess({ id: 'k', title: 'kid-dot', cwd: '/p/.hidden' })),
    ])]);
    expect(blockOf(html, 'kid-dot')).toContain('<div class="proj">.hidden</div>');
  });

  it('кольца 76/52/42 по глубине', () => {
    const html = page([node(sess({ title: 'l0' }), [node(sess({ title: 'l1' }), [
      node(sess({ title: 'l2' }), [node(sess({ title: 'l3' }))]),
    ])])]);
    const sizes = [...html.matchAll(/<svg width="(\d+)"/g)].map((m) => m[1]);
    expect(sizes).toEqual(['76', '52', '42', '42']);
  });

  it('контекст 0/100/150/нет — без NaN, 100% — целый круг', () => {
    for (const pct of [0, 100, 150, undefined, 'x', -5, 37]) {
      expect(page([node(sess({ agentContextPct: pct }))]), String(pct)).not.toContain('NaN');
    }
    const empty = page([node(sess({ agentContextPct: 0 }))]);
    expect(empty).not.toContain('<path');
    const full = page([node(sess({ agentContextPct: 100 }))]);
    expect(full).not.toContain('<path');
    expect(full).toMatch(/<circle[^>]*stroke=/);
    const part = page([node(sess({ agentContextPct: 37 }))]);
    expect(part).toContain('<path');
  });

  describe('кольцо по токенам, пороги из конфига streamdock', () => {
    const color = (over, opts) => page([node(sess(over))], opts).match(/<(?:path|circle)[^>]*stroke="(#[0-9a-f]{6})"/)[1];
    const [GRAY, WHITE, YELLOW, ORANGE] = ['#7d838c', '#e6e6e6', '#dfd94f', '#db6d28'];

    it('умолчания 150/200/300k, без токенов — проценты 15/20/30', () => {
      const tok = (agentContextTokens) => color({ agentContextTokens, agentContextPct: 5 });
      expect([149999, 150000, 200000, 300000].map(tok)).toEqual([GRAY, WHITE, YELLOW, ORANGE]);
      expect([14, 15, 20, 30].map((agentContextPct) => color({ agentContextPct }))).toEqual([GRAY, WHITE, YELLOW, ORANGE]);
    });

    it('своё contextTokenLevels.warn: 100 красит 120000 в жёлтый', () => {
      const opts = { contextTokenLevels: { bright: 50, warn: 100, hot: 300 } };
      expect(color({ agentContextTokens: 120000, agentContextPct: 5 }, opts)).toBe(YELLOW);
      expect(color({ agentContextTokens: 120000, agentContextPct: 5 })).toBe(GRAY);
      expect(color({ agentContextPct: 20 }, { contextLevels: { bright: 5, warn: 10, hot: 15 } })).toBe(ORANGE);
    });

    it('дуга по agentCompactPct, без него по agentContextPct', () => {
      const arc = (over) => page([node(sess(over))]).match(/<path d="([^"]+)"/)[1];
      expect(arc({ agentContextPct: 25, agentCompactPct: 61 })).toBe(arc({ agentContextPct: 61 }));
      expect(arc({ agentContextPct: 61, agentCompactPct: 0 })).toBe(arc({ agentContextPct: 61 }));
    });
  });

  it('пустой список — «нет живых сессий»', () => {
    expect(page([])).toContain('нет живых сессий');
  });

  it('ошибка — текст причины экранирован', () => {
    const html = page([], { error: 'claudeWt <off>' });
    expect(html).toContain('claudeWt &lt;off&gt;');
    expect(html).not.toContain('<off>');
  });

  it('meta refresh 10 с, подвал с хостом и временем', () => {
    const html = page([node(sess())], { host: 'n<b' });
    expect(html).toContain('<meta http-equiv="refresh" content="10">');
    expect(html).toContain('n&lt;b · обновлено 14:32:05');
    expect(html.startsWith('<!DOCTYPE html>')).toBe(true);
  });

  it('единственный script содержит Wake Lock и masonry-раскладку с fallback CSS grid', () => {
    const html = page([node(sess())]);
    expect(html.match(/<script/g)).toHaveLength(1);
    expect(html).toContain("navigator.wakeLock.request('screen')");
    expect(html).toContain('экран погаснет');
    // Fallback CSS grid остаётся для случая без JS.
    expect(html).toContain('.grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(380px, 1fr)); gap: 18px;');
    // Masonry CSS и JS-раскладка по колонкам .col.
    expect(html).toContain('.grid.masonry { display: flex; gap: 18px; align-items: flex-start; }');
    expect(html).toContain('.grid.masonry > .col { flex: 1 1 0; min-width: 0; display: flex; flex-direction: column; gap: 18px; }');
    expect(html).toContain("c.className='col'");
    expect(html).toContain("addEventListener('resize',layout)");
    // Обновление не зависит от скрипта: его делает meta refresh.
    expect(html.indexOf('http-equiv="refresh"')).toBeLessThan(html.indexOf('<script'));
  });
});

describe('буква модели (решение Стаса 05.12)', () => {
  const kid = (over = {}) => sess({ id: 'k', title: 'kid', headId: 'h', leaf: true, agentModelFamily: 'opus', ...over });
  const tree = (k) => page([node(sess({ id: 'h', title: 'head-x', leaf: false, agentModelFamily: 'sonnet' }), [node(k)])]);
  // Блок от открывающего тега до конца своей шапки (у листа детей нет).
  const blockWithModel = (html, title) => {
    const at = html.indexOf(`>${title}</div>`);
    const from = html.lastIndexOf('<div class="s ', at);
    const end = html.indexOf('</svg></div>', at) + '</svg></div>'.length;
    const tail = html.slice(end).match(/^<div class="model">[^<]*<\/div>/)?.[0] ?? '';
    return html.slice(from, end) + tail;
  };

  it('ребёнок head без своих детей с modelFamily — буква после шапки блока', () => {
    const html = tree(kid());
    const block = blockWithModel(html, 'kid');
    expect(block).toMatch(/^<div class="s [a-z]+ m"/);
    expect(block).toMatch(/<div class="title">kid<\/div><\/div><svg[^]*<\/svg><\/div><div class="model">O<\/div>$/);
  });

  it('буква — своей строкой в правом нижнем углу блока', () => {
    const css = page([node(kid())]).match(/\.s \.model \{[^}]*\}/)[0];
    expect(css).toContain('align-self: flex-end');
    expect(css).toContain('margin-top: auto');
    expect(page([node(kid())])).toMatch(/\.s\.m \{ display: flex; flex-direction: column; \}/);
  });

  it('у head буквы нет', () => {
    expect(blockWithModel(tree(kid()), 'head-x')).not.toContain('class="model"');
  });

  it('самостоятельная сессия, ребёнок без modelFamily, старый дамп без leaf — буквы нет', () => {
    expect(page([node(sess({ leaf: true, agentModelFamily: 'opus' }))])).not.toContain('<div class="model">');
    expect(tree(kid({ agentModelFamily: '' }))).not.toContain('<div class="model">');
    expect(tree(kid({ leaf: undefined }))).not.toContain('<div class="model">');
  });

  it('ребёнок закрытого head — корень страницы, но буква у него есть', () => {
    expect(page([node(kid())])).toContain('<div class="model">O</div>');
  });
});

describe('затемнение (dimmed, как строка stale пикера)', () => {
  // NOW — 2026-12-02 14:32:05 местного времени; порог по умолчанию 2 часа.
  const nowSec = NOW.getTime() / 1000;
  const fresh = { lastActivity: nowSec - 60 };
  const old = { lastActivity: nowSec - 3 * 3600 };
  const openTag = (html, title) => blockOf(html, title).match(/<div class="s [^"]*"[^>]*>/)[0];
  const dimmedBg = (hex) => {
    const [a, b] = [hex, '#0f0f11'].map((h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16)));
    return `#${a.map((v, i) => Math.round(v * 0.3 + b[i] * 0.7).toString(16).padStart(2, '0')).join('')}`;
  };

  it('устаревшая и свёрнутая — класс dimmed и фон, смешанный с фоном страницы на 0.3; свежая — нет', () => {
    const html = page([
      node(sess({ id: 'f', title: 'fresh', agentState: 'active', ...fresh })),
      node(sess({ id: 'o', title: 'old', agentState: 'active', ...old })),
      node(sess({ id: 'm', title: 'mini', agentState: 'active', ...fresh, minimized: true })),
    ]);
    expect(openTag(html, 'fresh')).not.toContain('dimmed');
    expect(openTag(html, 'fresh')).toContain(`background:${BG.active}`);
    for (const t of ['old', 'mini']) {
      expect(openTag(html, t), t).toContain(' dimmed"');
      expect(openTag(html, t), t).toContain(`background:${dimmedBg(BG.active)}`);
    }
  });

  it('погашенный ребёнок яркого родителя — непрозрачный фон своего статуса, не цвет родителя', () => {
    const html = page([node(sess({ id: 'h', title: 'head-x', agentState: 'active', ...fresh }), [
      node(sess({ id: 'c', title: 'kid-old', agentState: 'idle', ...old })),
    ])]);
    expect(openTag(html, 'kid-old')).toContain(`background:${dimmedBg(BG.idle)}`);
    expect(html).toContain('.kids > .s.dimmed { border-color: rgba(0,0,0,0.11); box-shadow: none; }');
  });

  it('порог из опции staleHours', () => {
    const s = sess({ title: 'mid', ...{ lastActivity: nowSec - 3 * 3600 } });
    expect(openTag(page([node(s)], { staleHours: 4 }), 'mid')).not.toContain('dimmed');
    expect(openTag(page([node(s)], { staleHours: 3 }), 'mid')).toContain('dimmed');
  });

  it('прозрачность 0.3 — у своей шапки и буквы прямыми селекторами, не у карточки', () => {
    const html = page([]);
    expect(html).toContain('.s.dimmed > .head, .s.dimmed > .model { opacity: 0.3; }');
    // opacity на карточке погасила бы ярких детей и просвечивала бы родителем.
    expect(html).not.toMatch(/\.s\.dimmed\s*\{[^}]*opacity/);
    expect(html).not.toMatch(/\.s\.dimmed \.head/);
  });

  it('свежий head с погашенным ребёнком сам не гаснет', () => {
    const html = page([node(sess({ id: 'h', title: 'head-x', agentState: 'active', ...fresh }), [
      node(sess({ id: 'c', title: 'kid-old', ...old })),
      node(sess({ id: 'd', title: 'kid-mini', ...fresh, minimized: true })),
    ])]);
    expect(openTag(html, 'head-x')).not.toContain('dimmed');
    expect(openTag(html, 'head-x')).toContain(`background:${BG.active}`);
    expect(openTag(html, 'kid-old')).toContain('dimmed');
    expect(openTag(html, 'kid-mini')).toContain('dimmed');
  });

  it('погашенный head не гасит свежего ребёнка', () => {
    const html = page([node(sess({ id: 'h', title: 'head-x', ...old }), [
      node(sess({ id: 'c', title: 'kid-fresh', agentState: 'active', ...fresh })),
    ])]);
    expect(openTag(html, 'head-x')).toContain('dimmed');
    expect(openTag(html, 'kid-fresh')).not.toContain('dimmed');
    expect(openTag(html, 'kid-fresh')).toContain(`background:${BG.active}`);
  });

  it('погашенные корни уходят в конец, порядок внутри групп прежний', () => {
    const html = page([
      node(sess({ id: 'o1', title: 'old-1', ...old })),
      node(sess({ id: 'f1', title: 'fresh-1', ...fresh })),
      node(sess({ id: 'm', title: 'mini', ...fresh, minimized: true })),
      node(sess({ id: 'f2', title: 'fresh-2', ...fresh })),
    ]);
    const at = (t) => html.indexOf(`>${t}</div>`);
    expect(at('fresh-1')).toBeLessThan(at('fresh-2'));
    expect(at('fresh-2')).toBeLessThan(at('old-1'));
    expect(at('old-1')).toBeLessThan(at('mini'));
  });

  it('погашенный head с ярким внуком остаётся на месте, погашенные дети — в конец своего ряда', () => {
    const html = page([
      node(sess({ id: 'h', title: 'head-x', ...old }), [
        node(sess({ id: 'k0', title: 'kid-old', ...old })),
        node(sess({ id: 'co', title: 'co-old', ...old }), [
          node(sess({ id: 'g', title: 'grand-fresh', agentState: 'active', ...fresh })),
        ]),
      ]),
      node(sess({ id: 'f', title: 'fresh-root', ...fresh })),
    ]);
    const at = (t) => html.indexOf(`>${t}</div>`);
    expect(at('head-x')).toBeLessThan(at('fresh-root'));
    expect(at('co-old')).toBeLessThan(at('kid-old'));
    expect(openTag(html, 'head-x')).toContain('dimmed');
    expect(openTag(html, 'grand-fresh')).not.toContain('dimmed');
  });

  it('без lastActivity и без minimized — не гаснет', () => {
    expect(openTag(page([node(sess())]), 'smi-parser')).not.toContain('dimmed');
  });
});

describe('остывающий кеш на дашборде', () => {
  const nowSec = NOW.getTime() / 1000;
  // Ход кончился 50 минут назад: до остывания 10 минут без пяти секунд.
  const at = nowSec - 3000;
  const cached = (over = {}) => sess({
    cacheAt: at, cacheOwn: { agentState: 'review', agentUpdated: at }, lastActivity: at, ...over,
  });

  it('перекрывает question, review, idle и цвет потомков, в том числе у ребёнка', () => {
    const html = page([
      node(cached({ title: 'r', agentState: 'review' })),
      node(cached({ title: 'q', agentState: 'question' })),
      node(cached({ title: 'i' })),
      node(cached({ title: 'w', agentChildrenActive: true }), [node(cached({ title: 'kid' }))]),
    ]);
    for (const title of ['r', 'q', 'i', 'w', 'kid']) {
      expect(blockOf(html, title), title).toContain(`background:${BG_CACHE}`);
    }
  });

  it('active не красится; до окна и после остывания — обычный цвет', () => {
    expect(page([node(cached({ agentState: 'active' }))])).not.toContain(BG_CACHE);
    expect(page([node(cached({ cacheAt: nowSec - 2000 }))])).not.toContain(BG_CACHE);
    expect(page([node(cached({ cacheAt: nowSec - 3600 }))])).not.toContain(BG_CACHE);
  });

  it('погашенная красная — смесь с фоном страницы и класс dimmed', () => {
    const block = blockOf(page([node(cached({ minimized: true }))]), 'smi-parser');
    expect(block).toContain('dimmed');
    expect(block).not.toContain(`background:${BG_CACHE}`);
    expect(block).toContain('background:#461718');
  });

  it('autoExtendIds гасит красный у корня и ребёнка, оставляя цвет статуса', () => {
    const html = page([
      node(cached({ id: 'root-ext', title: 'root-ext', agentState: 'review' }), [
        node(cached({ id: 'kid-ext', title: 'kid-ext', agentState: 'idle' })),
        node(cached({ id: 'kid-cold', title: 'kid-cold', agentState: 'idle' })),
      ]),
    ], { autoExtendIds: new Set(['root-ext', 'kid-ext']) });
    expect(blockOf(html, 'root-ext')).not.toContain('class="s cache');
    expect(blockOf(html, 'root-ext')).toContain(`background:${BG.review}`);
    expect(blockOf(html, 'kid-ext')).not.toContain('class="s cache');
    expect(blockOf(html, 'kid-ext')).toContain(`background:${BG.idle}`);
    expect(blockOf(html, 'kid-cold')).toContain('class="s cache');
    expect(blockOf(html, 'kid-cold')).toContain(`background:${BG_CACHE}`);
  });
});
