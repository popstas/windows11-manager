import { describe, it, expect } from 'vitest';
import fs from 'node:fs';

// Раскладка окна настроек трея: колонка вкладок слева, вкладка Claude разрезана
// на семь claude-wt-вкладок под общим заголовком. Поле, уехавшее не в ту
// секцию, найдётся поиском, но не там, где его ищут глазами.
describe('окно настроек: вкладки слева', () => {
  const html = fs.readFileSync(new URL('../../tauri-app/src/index.html', import.meta.url), 'utf8');
  const TABS = ['general', 'hotkeys', 'mqtt', 'cw-daemon', 'cw-terminal', 'cw-icons', 'cw-heads', 'cw-dashboard', 'cw-voice', 'cw-ha', 'log'];

  const buttons = [...html.matchAll(/<button\b[^>]*class="tab[^"]*"[^>]*data-tab="([^"]+)"/g)].map((m) => m[1]);
  const sections = [...html.matchAll(/<section\b[^>]*data-tab="([^"]+)"/g)].map((m) => m[1]);

  /** Разметка секции: от её открытия до ближайшего </section>. */
  function sectionHtml(id) {
    const start = html.search(new RegExp(`<section\\b[^>]*data-tab="${id}"`));
    expect(start, `section ${id}`).toBeGreaterThanOrEqual(0);
    return html.slice(start, html.indexOf('</section>', start));
  }

  it('кнопки вкладок в заданном порядке', () => expect(buttons).toEqual(TABS));

  it('заголовок claude-wt между MQTT и Daemon, разделитель перед Log', () => {
    const mqtt = html.indexOf('data-tab="mqtt"');
    const group = html.search(/class="tab-group"[^>]*>\s*claude-wt\s*</);
    const daemon = html.indexOf('data-tab="cw-daemon"');
    expect(group).toBeGreaterThan(mqtt);
    expect(group).toBeLessThan(daemon);
    const sep = html.indexOf('class="tab-sep"');
    expect(sep).toBeGreaterThan(html.indexOf('data-tab="cw-ha"'));
    expect(sep).toBeLessThan(html.indexOf('data-tab="log"'));
  });

  it('у каждой кнопки своя секция, и наоборот', () => expect([...sections].sort()).toEqual([...TABS].sort()));

  it('у секций, кроме log, есть data-title', () => {
    for (const id of TABS.filter((t) => t !== 'log')) {
      expect(html).toMatch(new RegExp(`<section\\b[^>]*data-tab="${id}"[^>]*data-title="[^"]+"`));
    }
  });

  it.each([
    ['cw-dashboard', 'data-cfg="claudeWt.cacheRedMin"'],
    ['cw-heads', 'id="tile_zones"'],
    ['cw-heads', 'id="head_zones"'],
    ['cw-daemon', 'id="inbox_pause"'],
    ['cw-daemon', 'id="claude_wt_enabled"'],
    ['cw-ha', 'data-cfg="homeassistant.slots"'],
    ['cw-icons', 'id="project_icons"'],
    ['cw-terminal', 'data-cfg="claudeWt.terminal"'],
    ['cw-voice', 'data-cfg="claudeWt.say.enabled"'],
  ])('в секции %s лежит %s', (id, needle) => expect(sectionHtml(id)).toContain(needle));

  it('есть поле поиска', () => expect(html).toContain('id="settings-search"'));
});
