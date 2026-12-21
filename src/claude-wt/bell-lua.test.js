/**
 * Звонок в wezterm.lua — настоящий обработчик 'bell' под заглушкой модуля
 * wezterm (wezterm/test/bell-harness.lua). Нужен интерпретатор Lua 5.4:
 * переменная LUA или lua5.4 / lua на PATH; без него тест пропускается — тогда
 * от расхождения js и lua сторожат только разбор констант в
 * bell-children-helpers.test.js.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { BELL_HEADER, BELL_QUIET_HEADER } from './bell-children-helpers.js';
import { createBellMailStore } from '../mqtt/bell-mail.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const WEZ = path.join(ROOT, 'wezterm', 'wezterm.lua');
const HARNESS = path.join(ROOT, 'wezterm', 'test', 'bell-harness.lua');
const CASES = JSON.parse(fs.readFileSync(path.join(ROOT, 'wezterm', 'bell-title-cases.json'), 'utf8'));

function findLua() {
  for (const bin of [process.env.LUA, 'lua5.4', 'lua'].filter(Boolean)) {
    const r = spawnSync(bin, ['-e', 'io.write(_VERSION)'], { encoding: 'utf8' });
    if (r.status === 0 && r.stdout.includes('5.4')) return bin;
  }
  return '';
}
const LUA = findLua();
const US = '\x1f';

describe.skipIf(!LUA)('wezterm.lua: звонок по режимам', () => {
  let home;
  beforeEach(() => { home = fs.mkdtempSync(path.join(os.tmpdir(), 'bell-')); });
  afterEach(() => { fs.rmSync(home, { recursive: true, force: true }); });

  const flag = name => fs.writeFileSync(path.join(home, name), '');
  const list = (text) => fs.writeFileSync(path.join(home, '.wezterm-bell-children'), text);
  const quiet = (text) => fs.writeFileSync(path.join(home, '.wezterm-bell-quiet'), text);
  const nowSec = () => Math.floor(Date.now() / 1000);
  // [cmd, key, title] → 'play' | 'mute' на каждую строку.
  function bell(rows, { layout = 'single', detail = false } = {}) {
    const input = rows.map(r => r.join(US)).join('\n') + '\n';
    const r = spawnSync(LUA, [HARNESS, WEZ, home, layout, detail ? 'detail' : 'summary'], { input, encoding: 'utf8' });
    expect(r.stderr).toBe('');
    expect(r.status).toBe(0);
    return r.stdout.trim().split('\n');
  }

  it('без флагов звенят все, и дети из списка тоже', () => {
    list(`${BELL_HEADER} ${nowSec()}\nkid\n`);
    expect(bell([['keep', '', '✳ kid'], ['keep', '', 'boss']])).toEqual(['play', 'play']);
  });

  it('off — молчат все', () => {
    flag('.wezterm-bell-off');
    expect(bell([['keep', '', 'boss']])).toEqual(['mute']);
  });

  it('off важнее no children', () => {
    flag('.wezterm-bell-off');
    flag('.wezterm-bell-children-off');
    expect(bell([['keep', '', 'boss']])).toEqual(['mute']);
  });

  it('no children: ключ каждой фикстуры заголовка совпадает с js', () => {
    flag('.wezterm-bell-children-off');
    const rows = CASES.filter(c => c.key).map(c => ['set', c.key, c.title]);
    expect(bell(rows)).toEqual(rows.map(() => 'mute'));
  });

  it('no children: не тот ключ — звенит', () => {
    flag('.wezterm-bell-children-off');
    const rows = CASES.filter(c => c.key).map(c => ['set', `${c.key}x`, c.title]);
    expect(bell(rows)).toEqual(rows.map(() => 'play'));
  });

  it('no children: пустой заголовок не совпадает ни с чем', () => {
    flag('.wezterm-bell-children-off');
    list(`${BELL_HEADER} ${nowSec()}\n\n`);
    expect(bell([['keep', '', '   ']])).toEqual(['play']);
  });

  it('no children: нет файла списка — звенят все', () => {
    flag('.wezterm-bell-children-off');
    expect(bell([['keep', '', 'kid']])).toEqual(['play']);
  });

  it('no children: протухший список — звенят все', () => {
    flag('.wezterm-bell-children-off');
    list(`${BELL_HEADER} ${nowSec() - 1000}\nkid\n`);
    expect(bell([['keep', '', 'kid']])).toEqual(['play']);
  });

  it('no children: время из будущего — тоже не верится', () => {
    flag('.wezterm-bell-children-off');
    list(`${BELL_HEADER} ${nowSec() + 1000}\nkid\n`);
    expect(bell([['keep', '', 'kid']])).toEqual(['play']);
  });

  it('no children: битый заголовок или пустой файл — звенят все', () => {
    flag('.wezterm-bell-children-off');
    list('kid\nkid\n');
    expect(bell([['keep', '', 'kid']])).toEqual(['play']);
    list('');
    expect(bell([['keep', '', 'kid']])).toEqual(['play']);
  });

  it('no children: сбой внутри проверки — звенит', () => {
    flag('.wezterm-bell-children-off');
    list(`${BELL_HEADER} ${nowSec()}\nkid\n`);
    expect(bell([['keep', '', '!error']])).toEqual(['play']);
  });

  it('quiet: окно из списка тихих молчит без флагов', () => {
    quiet(`${BELL_QUIET_HEADER} ${nowSec()}\nhead\n`);
    expect(bell([['keep', '', '✳ head'], ['keep', '', 'boss']])).toEqual(['mute', 'play']);
  });

  it('quiet: молчит и в режиме no children, даже если не ребёнок', () => {
    flag('.wezterm-bell-children-off');
    quiet(`${BELL_QUIET_HEADER} ${nowSec()}\nhead\n`);
    list(`${BELL_HEADER} ${nowSec()}\nkid\n`);
    expect(bell([['keep', '', 'head'], ['keep', '', 'kid'], ['keep', '', 'boss']])).toEqual(['mute', 'mute', 'play']);
  });

  it('quiet: протухший, из будущего, битый или чужой заголовок — звенит', () => {
    for (const text of [
      `${BELL_QUIET_HEADER} ${nowSec() - 1000}\nhead\n`,
      `${BELL_QUIET_HEADER} ${nowSec() + 1000}\nhead\n`,
      'head\n',
      `${BELL_HEADER} ${nowSec()}\nhead\n`,
      '',
    ]) {
      quiet(text);
      expect(bell([['keep', '', 'head']])).toEqual(['play']);
    }
  });

  it('quiet: сбой внутри проверки — звенит', () => {
    quiet(`${BELL_QUIET_HEADER} ${nowSec()}\nhead\n`);
    expect(bell([['keep', '', '!error']])).toEqual(['play']);
  });

  describe('active Codex mail', () => {
    const sessionId = 'a0000000-0000-4000-8000-000000000001';
    const row = (expires, pid = 42, title = 'co-mail') => `${expires}\t${sessionId}\t${pid}\t7\t${title}\n`;
    const header = (generated, version = 2) => `# wezterm-bell-mail ${version} ${generated}\n`;
    const input = ['keep', '', '[Z] ✳ co-mail'];
    const mailFile = () => path.join(home, '.wezterm-bell-mail');
    const mail = text => fs.writeFileSync(mailFile(), text);
    const fixture = (now = nowSec() * 1000) => header(now) + row(now + 299_000);

    it('mutes repeated bells for the listed PID and normalized title and logs the mail cause', () => {
      mail(fixture());
      expect(bell([input, input, ['keep', '', 'boss']], { detail: true })).toEqual([
        'bell mute (mail): co-mail', 'bell mute (mail): co-mail', 'bell play (on): boss',
      ]);
    });

    it.each(['other-pid', 'other-pane', 'tabs', 'split', 'windows', 'no-pid', 'no-gui', 'error'])(
      '%s fails open for mail', (layout) => {
        mail(fixture());
        expect(bell([input], { layout })).toEqual(['play']);
      },
    );

    it('checks each row expiry even with a fresh header and a different live row', () => {
      const now = nowSec() * 1000;
      mail(header(now) + row(now - 1000) + row(now + 299_000, 42, 'live'));
      expect(bell([input, ['keep', '', 'live']])).toEqual(['play', 'mute']);
    });

    it('invalid, stale, future, unreadable, or absent lists leave the bell audible', () => {
      const now = nowSec() * 1000;
      expect(bell([input])).toEqual(['play']);
      for (const text of [
        header(now - 301_000) + row(now + 299_000),
        header(now + 60_000) + row(now + 299_000),
        fixture(now).replace('\t7\t', '\t8\t'),
        header(now, 1) + row(now + 299_000),
        fixture(now) + 'corrupt row\n',
        header(now) + row(now + 299_000, 0),
        header(now) + row(now + 299_000, 42, 'co-mail\tmore'),
        header(now) + row(now + 299_000, 42, 'co-mail\u0085'),
        fixture(now) + row(now + 298_000),
      ]) {
        mail(text);
        expect(bell([input])).toEqual(['play']);
      }
      fs.unlinkSync(mailFile());
      fs.mkdirSync(mailFile());
      expect(bell([input])).toEqual(['play']);
    });

    it('continues applying off, children and quiet when the mail context cannot be confirmed', () => {
      mail(fixture());
      flag('.wezterm-bell-children-off');
      list(`${BELL_HEADER} ${nowSec()}\nkid\n`);
      quiet(`${BELL_QUIET_HEADER} ${nowSec()}\nhead\n`);
      expect(bell([input, ['keep', '', 'kid'], ['keep', '', 'head']], { layout: 'split' }))
        .toEqual(['play', 'mute', 'mute']);
      flag('.wezterm-bell-off');
      expect(bell([input], { layout: 'split', detail: true })).toEqual(['bell mute (off): co-mail']);
    });

    it('reads the actual manager publication and observes human clear', async () => {
      const store = createBellMailStore({
        listPanes: async () => [{ pane_id: 7, title: 'co-mail' }],
        file: mailFile(), resolveTitles: () => new Map([[sessionId, { pid: 42, titleKey: 'co-mail' }]]), log: () => {},
      });
      try {
        await store.start();
        const prepared = {
          operation: 'prepare', protocol: 2, generation: 1, sessionId,
          letterId: 'b0000000-0000-4000-8000-000000000001',
          attemptId: 'c0000000-0000-4000-8000-000000000001',
          promptHash: 'f'.repeat(64),
        };
        await store.apply(prepared);
        expect(bell([input])).toEqual(['play']);
        expect(await store.apply({ ...prepared, operation: 'activateV2', deadlineAt: Date.now() + 750, turnId: 'turn-a' }))
          .toMatchObject({ applied: true });
        expect(bell([input])).toEqual(['mute']);
        await store.apply({ operation: 'human', sessionId, turnId: 'turn-b' });
        expect(bell([input])).toEqual(['play']);
      } finally {
        await store.stop();
      }
    });
  });
});
