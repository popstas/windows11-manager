import { describe, it, expect } from 'vitest';
import {
  BUILTIN_HEAD_ICON, resolveIconPath, iconFor, headsDirFor, planIcons, iconsSidecarPath, publishedIcons,
  projectIcons, headIcon, headModeOf, badgeFor, badPatterns, badCommonPatterns,
} from './window-icons-helpers.js';
import { mergeClaudeWtConfig } from './daemon-helpers.js';

const cfg = mergeClaudeWtConfig({
  profile: 'popstas',
  sessionsFile: 'V:/.ccfzf.sessions.json',
  windowIcons: { profiles: { popstas: 'C:\\ico\\me.ico', home: 'C:\\ico\\me.ico', ExpertizeMe: 'C:\\ico\\exp.ico' } },
  projects: [
    { name: 'home', cwd: '/p/home', profile: 'home' },
    { name: 'exp', cwd: '/p/exp', profile: 'ExpertizeMe' },
    { name: 'own', cwd: '/p/own', profile: 'home', icon: 'D:\\pics\\own.png' },
    { name: 'bare', cwd: '/p/bare', profile: '' },
  ],
});

describe('iconFor', () => {
  const iconMode = mergeClaudeWtConfig({ ...cfg, windowIcons: { ...cfg.windowIcons, headMode: 'icon' } });

  it('head по умолчанию — иконка проекта и значок head на кнопке', () => {
    const heads = new Set(['h1']);
    expect(iconFor({ sessionId: 'h1', cwd: '/p/own' }, { heads, cfg }))
      .toEqual({ icon: 'D:\\pics\\own.png', overlay: BUILTIN_HEAD_ICON });
  });

  it('head без иконки проекта — только значок, иконку окна не трогать', () => {
    expect(iconFor({ sessionId: 'h1', cwd: '/p/bare' }, { heads: new Set(['h1']), cfg }))
      .toEqual({ icon: '', overlay: BUILTIN_HEAD_ICON });
  });

  it('head в режиме icon — значок head вместо иконки, без значка на кнопке', () => {
    expect(iconFor({ sessionId: 'h1', cwd: '/p/own' }, { heads: new Set(['h1']), cfg: iconMode }))
      .toEqual({ icon: BUILTIN_HEAD_ICON, overlay: '' });
  });

  it('head со своей иконкой в конфиге — она и значком, и заменой', () => {
    const own = mergeClaudeWtConfig({ windowIcons: { head: 'C:\\icons\\king.ico' } });
    expect(iconFor({ sessionId: 'h1', cwd: '' }, { heads: new Set(['h1']), cfg: own }))
      .toEqual({ icon: '', overlay: 'C:\\icons\\king.ico' });
    const ownReplace = mergeClaudeWtConfig({ windowIcons: { head: 'C:\\icons\\king.ico', headMode: 'icon' } });
    expect(iconFor({ sessionId: 'h1', cwd: '' }, { heads: new Set(['h1']), cfg: ownReplace }))
      .toEqual({ icon: 'C:\\icons\\king.ico', overlay: '' });
  });

  it('не-head — без значка в обоих режимах', () => {
    for (const c of [cfg, iconMode]) {
      expect(iconFor({ sessionId: 's', cwd: '/p/own' }, { heads: new Set(['h1']), cfg: c }))
        .toEqual({ icon: 'D:\\pics\\own.png', overlay: '' });
    }
  });

  it('без своей иконки — по профилю проекта, как у профилей wt', () => {
    expect(iconFor({ sessionId: 's', cwd: '/p/home' }, { heads: new Set(), cfg })).toEqual({ icon: 'C:\\ico\\me.ico', overlay: '' });
    expect(iconFor({ sessionId: 's', cwd: '/p/exp' }, { heads: new Set(), cfg })).toEqual({ icon: 'C:\\ico\\exp.ico', overlay: '' });
  });

  it('сессия вне проектов — по общему профилю claudeWt.profile', () => {
    expect(iconFor({ sessionId: 's', cwd: '/p/elsewhere' }, { heads: new Set(), cfg })).toEqual({ icon: 'C:\\ico\\me.ico', overlay: '' });
  });

  it('проект с явно пустым профилем — иконку не трогать', () => {
    expect(iconFor({ sessionId: 's', cwd: '/p/bare' }, { heads: new Set(), cfg })).toEqual({ icon: '', overlay: '' });
  });

  it('профиль без иконки в карте — иконку не трогать', () => {
    const c = mergeClaudeWtConfig({ profile: 'Unknown', projects: [] });
    expect(iconFor({ sessionId: 's', cwd: '/x' }, { heads: new Set(), cfg: c })).toEqual({ icon: '', overlay: '' });
  });

  it('встроенной карты профилей нет — без конфига дети без иконки', () => {
    const c = mergeClaudeWtConfig({ profile: 'popstas', projects: [{ name: 'home', cwd: '/p/home', profile: 'home' }] });
    expect(c.windowIcons.profiles).toEqual({});
    expect(iconFor({ sessionId: 's', cwd: '/p/home' }, { heads: new Set(), cfg: c })).toEqual({ icon: '', overlay: '' });
  });

  it('карта профилей из конфига доходит как есть', () => {
    const c = mergeClaudeWtConfig({ windowIcons: { profiles: { mine: 'icons/mine.ico' } } });
    expect(c.windowIcons.profiles).toEqual({ mine: 'icons/mine.ico' });
  });
});

describe('resolveIconPath', () => {
  it('относительный путь — от корня репозитория, с разделителем корня', () => {
    expect(resolveIconPath('icons/head-badge.ico', 'C:\\repo')).toBe('C:\\repo\\icons\\head-badge.ico');
    expect(resolveIconPath('icons/head-badge.ico', '/srv/repo/')).toBe('/srv/repo/icons/head-badge.ico');
  });

  it('абсолютный путь не трогается', () => {
    expect(resolveIconPath('D:\\pics\\own.png', 'C:\\repo')).toBe('D:\\pics\\own.png');
    expect(resolveIconPath('C:/pics/own.png', 'C:\\repo')).toBe('C:/pics/own.png');
  });

  it('пусто — пусто', () => {
    expect(resolveIconPath('', 'C:\\repo')).toBe('');
  });
});

describe('headsDirFor', () => {
  it('рядом с sessionsFile, если не задан явно', () => {
    expect(headsDirFor(cfg)).toBe('V:/.ccfzf/heads');
  });

  it('явный headsDir главнее', () => {
    const c = mergeClaudeWtConfig({ sessionsFile: 'V:/.ccfzf.sessions.json', windowIcons: { headsDir: 'X:/heads' } });
    expect(headsDirFor(c)).toBe('X:/heads');
  });

  it('без sessionsFile — некуда смотреть', () => {
    expect(headsDirFor(mergeClaudeWtConfig({}))).toBe('');
  });
});

describe('planIcons', () => {
  const A = { icon: 'a.ico' };
  const HEAD = { icon: 'a.ico', overlay: 'head-badge.ico' };

  it('новое окно получает иконку', () => {
    const { ops, next } = planIcons(new Map(), new Map([[1, A]]), new Set([1]));
    expect(ops).toEqual([{ id: 1, kind: 'icon', path: 'a.ico' }]);
    expect(next.get(1)).toEqual({ icon: 'a.ico' });
  });

  it('новое окно head — иконка проекта и значок', () => {
    const { ops, next } = planIcons(new Map(), new Map([[1, HEAD]]), new Set([1]));
    expect(ops).toEqual([
      { id: 1, kind: 'icon', path: 'a.ico' },
      { id: 1, kind: 'overlay', path: 'head-badge.ico' },
    ]);
    expect(next.get(1)).toEqual(HEAD);
  });

  it('то же самое — без вызовов', () => {
    expect(planIcons(new Map([[1, A]]), new Map([[1, A]]), new Set([1])).ops).toEqual([]);
    expect(planIcons(new Map([[1, HEAD]]), new Map([[1, HEAD]]), new Set([1])).ops).toEqual([]);
  });

  it('окно стало head — только значок, иконку не трогать', () => {
    expect(planIcons(new Map([[1, A]]), new Map([[1, HEAD]]), new Set([1])).ops)
      .toEqual([{ id: 1, kind: 'overlay', path: 'head-badge.ico' }]);
  });

  it('смена режима badge → icon — иконка — значок head, значок на кнопке снять', () => {
    expect(planIcons(new Map([[1, HEAD]]), new Map([[1, { icon: 'head-badge.ico', overlay: '' }]]), new Set([1])).ops)
      .toEqual([
        { id: 1, kind: 'icon', path: 'head-badge.ico' },
        { id: 1, kind: 'overlay', path: '' },
      ]);
  });

  it('иконку больше не надо — снять, но только если ставили мы', () => {
    const { ops, next } = planIcons(new Map([[1, A]]), new Map([[1, { icon: '', overlay: '' }]]), new Set([1]));
    expect(ops).toEqual([{ id: 1, kind: 'icon', path: '' }]);
    expect(next.has(1)).toBe(false);
    expect(planIcons(new Map(), new Map([[2, { icon: '', overlay: '' }]]), new Set([2])).ops).toEqual([]);
  });

  it('живое окно без сессии — снять и иконку, и значок', () => {
    expect(planIcons(new Map([[1, HEAD]]), new Map(), new Set([1])).ops).toEqual([
      { id: 1, kind: 'icon', path: '' },
      { id: 1, kind: 'overlay', path: '' },
    ]);
  });

  it('закрытое окно забывается без вызовов', () => {
    const { ops, next } = planIcons(new Map([[1, HEAD]]), new Map(), new Set());
    expect(ops).toEqual([]);
    expect(next.size).toBe(0);
  });
});

describe('headModeOf', () => {
  it('умолчание и мусор — badge, icon — icon', () => {
    expect(headModeOf(mergeClaudeWtConfig({}))).toBe('badge');
    expect(headModeOf(mergeClaudeWtConfig({ windowIcons: { headMode: 'nonsense' } }))).toBe('badge');
    expect(headModeOf(mergeClaudeWtConfig({ windowIcons: { headMode: 'icon' } }))).toBe('icon');
  });
});

describe('iconsSidecarPath', () => {
  it('рядом с файлом состояния', () => {
    expect(iconsSidecarPath('C:/Users/p/AppData/Local/windows11-manager/claude-wt.json'))
      .toBe('C:/Users/p/AppData/Local/windows11-manager/window-icons.json');
  });

  it('без каталога — некуда', () => {
    expect(iconsSidecarPath('s')).toBe('');
    expect(iconsSidecarPath(undefined)).toBe('');
  });
});

describe('publishedIcons', () => {
  it('по sessionId, абсолютным путём; без иконки — пустая строка', () => {
    const sessions = [{ id: 1, sessionId: 'h' }, { id: 2, sessionId: 'c' }, { id: 3, sessionId: 'n' }];
    const wanted = new Map([
      [1, { icon: 'icons/head-badge.ico', overlay: '' }], [2, { icon: 'C:\\ico\\w11m.ico', overlay: '' }], [3, { icon: '', overlay: '' }],
    ]);
    expect(publishedIcons(sessions, wanted, 'C:\\repo')).toEqual({
      h: 'C:\\repo\\icons\\head-badge.ico', c: 'C:\\ico\\w11m.ico', n: '',
    });
  });

  it('head со значком — читателю иконка проекта, значок head только на панели задач', () => {
    const sessions = [{ id: 1, sessionId: 'h' }];
    const wanted = new Map([[1, { icon: 'C:\\ico\\home.ico', overlay: 'icons/head-badge.ico' }]]);
    expect(publishedIcons(sessions, wanted, 'C:\\repo')).toEqual({ h: 'C:\\ico\\home.ico' });
  });
});

describe('projectIcons', () => {
  // Строке без окна (история, проекты пикера) иконку решают так же, как окну
  // не-head сессии того же каталога: иначе одна сессия выглядела бы в списке
  // по-разному с окном и без него.
  it('cwd → абсолютный путь, как у окна сессии того же каталога', () => {
    const icons = projectIcons(cfg, 'C:\\repo');
    expect(icons).toEqual({
      '/p/home': 'C:\\ico\\me.ico',
      '/p/exp': 'C:\\ico\\exp.ico',
      '/p/own': 'D:\\pics\\own.png',
      // '/p/bare' — явно пустой профиль: и окну этого каталога иконки нет.
    });
  });

  it('относительный путь иконки — от корня репозитория', () => {
    const own = mergeClaudeWtConfig({ projects: [{ name: 'a', cwd: '/p/a', icon: 'icons/a.ico' }] });
    expect(projectIcons(own, 'C:\\repo')).toEqual({ '/p/a': 'C:\\repo\\icons\\a.ico' });
  });

  it('проект без иконки и без профиля с иконкой в карту не попадает', () => {
    const bare = mergeClaudeWtConfig({ projects: [{ name: 'a', cwd: '/p/a' }] });
    expect(projectIcons(bare, 'C:\\repo')).toEqual({});
  });
});

describe('выключенные иконки окон', () => {
  // Человек выключил иконки окнам — у строк без окна их тоже нет: иначе
  // история рисовала бы то, чего на экране нет ни у одного окна.
  it('ни иконок проектов, ни значка head', () => {
    const off = mergeClaudeWtConfig({
      windowIcons: { enabled: false },
      projects: [{ name: 'a', cwd: '/p/a', icon: 'C:\\a.ico' }],
    });
    expect(projectIcons(off, 'C:\\repo')).toEqual({});
    expect(headIcon(off, 'C:\\repo')).toBe('');
  });
});

describe('headIcon', () => {
  it('режим badge (умолчание) — пусто: закрытый head в истории идёт с иконкой проекта', () => {
    expect(headIcon(mergeClaudeWtConfig({}), 'C:\\repo')).toBe('');
    expect(headIcon(mergeClaudeWtConfig({ windowIcons: { head: 'C:\\icons\\king.ico' } }), 'C:\\repo')).toBe('');
  });

  it('режим icon — встроенный значок head от корня репозитория', () => {
    expect(headIcon(mergeClaudeWtConfig({ windowIcons: { headMode: 'icon' } }), 'C:\\repo'))
      .toBe('C:\\repo\\icons\\head-badge.ico');
  });

  it('режим icon — свой значок head из конфига как есть', () => {
    const own = mergeClaudeWtConfig({ windowIcons: { head: 'C:\\icons\\king.ico', headMode: 'icon' } });
    expect(headIcon(own, 'C:\\repo')).toBe('C:\\icons\\king.ico');
  });
});

describe('значки проекта по заголовку', () => {
  const badged = mergeClaudeWtConfig({
    windowIcons: { profiles: {} },
    projects: [
      { name: 'exp', cwd: '/p/exp', icon: 'C:\\ico\\exp.ico', badges: [
        { match: '^planfix_bot-tg-', icon: 'C:\\ico\\planfix.ico' },
        { match: '-tg-', icon: 'C:\\ico\\telegram.ico' },
      ] },
      { name: 'home', cwd: '/p/home', badges: [{ match: '([', icon: 'C:\\ico\\bad.ico' }, { match: '^srb-', icon: 'C:\\ico\\serbia.ico' }] },
    ],
  });
  const none = new Set();

  it('первое совпавшее правило: planfix раньше tg', () => {
    expect(iconFor({ sessionId: 's', cwd: '/p/exp', title: 'planfix_bot-tg-42' }, { heads: none, cfg: badged }))
      .toEqual({ icon: 'C:\\ico\\exp.ico', overlay: 'C:\\ico\\planfix.ico' });
  });

  it('второе правило, если первое не совпало', () => {
    expect(iconFor({ sessionId: 's', cwd: '/p/exp', title: 'foo-tg-bar' }, { heads: none, cfg: badged }).overlay)
      .toBe('C:\\ico\\telegram.ico');
  });

  it('не совпало ничего — без значка', () => {
    expect(iconFor({ sessionId: 's', cwd: '/p/exp', title: 'daily' }, { heads: none, cfg: badged }).overlay).toBe('');
  });

  it('правила чужого проекта не действуют', () => {
    expect(iconFor({ sessionId: 's', cwd: '/p/home', title: 'foo-tg-bar' }, { heads: none, cfg: badged }).overlay).toBe('');
  });

  it('подкаталог проекта — не проект, как у иконки', () => {
    expect(iconFor({ sessionId: 's', cwd: '/p/exp/sub', title: 'foo-tg-bar' }, { heads: none, cfg: badged }).overlay).toBe('');
  });

  it('кривой регэксп пропускается, следующее правило работает', () => {
    expect(iconFor({ sessionId: 's', cwd: '/p/home', title: 'srb-visa' }, { heads: none, cfg: badged }).overlay)
      .toBe('C:\\ico\\serbia.ico');
  });

  it('head в режиме badge — значок head главнее правила', () => {
    expect(iconFor({ sessionId: 'h', cwd: '/p/exp', title: 'planfix_bot-tg-1' }, { heads: new Set(['h']), cfg: badged }).overlay)
      .toBe(BUILTIN_HEAD_ICON);
  });

  it('head в режиме icon — слот свободен, правило работает', () => {
    const badgedIcon = { ...badged, windowIcons: { ...badged.windowIcons, headMode: 'icon' } };
    expect(iconFor({ sessionId: 'h', cwd: '/p/exp', title: 'planfix_bot-tg-1' }, { heads: new Set(['h']), cfg: badgedIcon }).overlay)
      .toBe('C:\\ico\\planfix.ico');
  });

  it('без заголовка — без значка', () => {
    expect(iconFor({ sessionId: 's', cwd: '/p/exp' }, { heads: none, cfg: badged }).overlay).toBe('');
  });

  it('badgeFor без проекта — пусто', () => {
    expect(badgeFor('foo-tg-bar', undefined)).toBe('');
  });

  it('badPatterns называет кривые регэкспы', () => {
    expect(badPatterns(badged)).toEqual(['([']);
  });

  it('мусорные элементы badges отбрасываются при разборе', () => {
    const cfgJunk = mergeClaudeWtConfig({ projects: [{ name: 'x', cwd: '/x', badges: [{ match: '', icon: 'a' }, { match: 'a' }, 'str', null] }] });
    expect(cfgJunk.projects[0]).not.toHaveProperty('badges');
  });

  // Путь обрезается, регэксп — нет: пробел в нём часть образца.
  it('годные правила переживают разбор: путь обрезан, регэксп как есть', () => {
    const cfgOk = mergeClaudeWtConfig({ projects: [{ name: 'x', cwd: '/x', badges: [{ match: ' tg ', icon: ' C:\\a.ico ' }, null] }] });
    expect(cfgOk.projects[0].badges).toEqual([{ match: ' tg ', icon: 'C:\\a.ico' }]);
  });
});

describe('общие значки по заголовку (windowIcons.badges)', () => {
  // Решение Стаса 26.11: coord (`^co-`) — тоже head, и отличить его от head
  // на панели задач можно только своим значком. Общее правило выше значка head.
  const COORD = 'C:\\ico\\coord-badge.ico';
  const common = mergeClaudeWtConfig({
    windowIcons: {
      profiles: {},
      badges: [{ match: '([', icon: 'C:\\ico\\bad.ico' }, { match: '^co-', icon: COORD }],
    },
    projects: [
      { name: 'exp', cwd: '/p/exp', icon: 'C:\\ico\\exp.ico', badges: [{ match: '-tg-', icon: 'C:\\ico\\telegram.ico' }] },
    ],
  });
  const heads = new Set(['h']);
  const none = new Set();

  it('head в режиме badge — общее правило главнее значка head, иконка проекта на месте', () => {
    expect(iconFor({ sessionId: 'h', cwd: '/p/exp', title: 'co-coord-badge' }, { heads, cfg: common }))
      .toEqual({ icon: 'C:\\ico\\exp.ico', overlay: COORD });
  });

  it('head без совпадения — значок head, как сегодня', () => {
    expect(iconFor({ sessionId: 'h', cwd: '/p/exp', title: 'hide-dimmed-windows-head' }, { heads, cfg: common }).overlay)
      .toBe(BUILTIN_HEAD_ICON);
  });

  it('head в режиме icon — главная иконка значок head, значок на кнопке — общее правило', () => {
    const iconCfg = { ...common, windowIcons: { ...common.windowIcons, headMode: 'icon' } };
    expect(iconFor({ sessionId: 'h', cwd: '/p/exp', title: 'co-x-tg-y' }, { heads, cfg: iconCfg }))
      .toEqual({ icon: BUILTIN_HEAD_ICON, overlay: COORD });
  });

  it('общее правило главнее проектных badges', () => {
    expect(iconFor({ sessionId: 's', cwd: '/p/exp', title: 'co-x-tg-y' }, { heads: none, cfg: common }).overlay)
      .toBe(COORD);
  });

  it('общее не совпало — проектное правило работает', () => {
    expect(iconFor({ sessionId: 's', cwd: '/p/exp', title: 'x-tg-y' }, { heads: none, cfg: common }).overlay)
      .toBe('C:\\ico\\telegram.ico');
  });

  it('действует и вне проектов', () => {
    expect(iconFor({ sessionId: 's', cwd: '/elsewhere', title: 'co-z' }, { heads: none, cfg: common }).overlay)
      .toBe(COORD);
  });

  it('кривой регэксп пропускается, следующее правило работает', () => {
    expect(badCommonPatterns(common)).toEqual(['([']);
    expect(iconFor({ sessionId: 'h', cwd: '/p/exp', title: 'co-z' }, { heads, cfg: common }).overlay)
      .toBe(COORD);
  });

  it('без ключа — как сегодня: head со значком head, сессия с проектным', () => {
    const plain = mergeClaudeWtConfig({ ...common, windowIcons: { profiles: {} } });
    expect(plain.windowIcons.badges).toEqual([]);
    expect(iconFor({ sessionId: 'h', cwd: '/p/exp', title: 'co-x' }, { heads, cfg: plain }).overlay).toBe(BUILTIN_HEAD_ICON);
    expect(iconFor({ sessionId: 's', cwd: '/p/exp', title: 'co-x-tg-y' }, { heads: none, cfg: plain }).overlay)
      .toBe('C:\\ico\\telegram.ico');
  });

  it('badCommonPatterns называет кривые регэкспы общих правил, badPatterns — только проектных', () => {
    expect(badCommonPatterns(common)).toEqual(['([']);
    expect(badPatterns(common)).toEqual([]);
  });

  it('мусор отбрасывается при разборе, годное — путь обрезан, регэксп как есть', () => {
    const junk = mergeClaudeWtConfig({ windowIcons: { badges: [{ match: '', icon: 'a' }, { match: 'a' }, 'str', null, { match: ' co ', icon: ' C:\\a.ico ' }] } });
    expect(junk.windowIcons.badges).toEqual([{ match: ' co ', icon: 'C:\\a.ico' }]);
    expect(mergeClaudeWtConfig({ windowIcons: { badges: 'nope' } }).windowIcons.badges).toEqual([]);
  });
});

describe('владелец сессии из дампа (projectCwd)', () => {
  // Сессия из worktree (`/p/exp.feat`) или подкаталога: своей записи в
  // projects нет, владельца назвал ccfzf. Иконка, значки и профиль — его.
  const owned = mergeClaudeWtConfig({
    windowIcons: { profiles: { ExpertizeMe: 'C:\\ico\\exp.ico', home: 'C:\\ico\\me.ico' } },
    projects: [
      { name: 'exp', cwd: '/p/exp', icon: 'C:\\ico\\exp-own.ico', badges: [{ match: '-tg-', icon: 'C:\\ico\\telegram.ico' }] },
      { name: 'home', cwd: '/p/home', profile: 'home' },
      { name: 'wt-own', cwd: '/p/home.long', icon: 'C:\\ico\\long.ico' },
    ],
  });
  const none = new Set();

  it('иконка и значок badges — проекта-владельца', () => {
    expect(iconFor({ sessionId: 's', cwd: '/p/exp.feat', projectCwd: '/p/exp', title: 'a-tg-b' }, { heads: none, cfg: owned }))
      .toEqual({ icon: 'C:\\ico\\exp-own.ico', overlay: 'C:\\ico\\telegram.ico' });
  });

  it('иконка через профиль wt владельца', () => {
    expect(iconFor({ sessionId: 's', cwd: '/p/home/sub', projectCwd: '/p/home' }, { heads: none, cfg: owned }).icon)
      .toBe('C:\\ico\\me.ico');
  });

  it('head из worktree — иконка владельца и значок head', () => {
    expect(iconFor({ sessionId: 'h', cwd: '/p/exp.feat', projectCwd: '/p/exp' }, { heads: new Set(['h']), cfg: owned }))
      .toEqual({ icon: 'C:\\ico\\exp-own.ico', overlay: BUILTIN_HEAD_ICON });
  });

  it('без projectCwd — как сегодня, по точному cwd', () => {
    expect(iconFor({ sessionId: 's', cwd: '/p/exp.feat', title: 'a-tg-b' }, { heads: none, cfg: owned }))
      .toEqual({ icon: '', overlay: '' });
    expect(iconFor({ sessionId: 's', cwd: '/p/exp', projectCwd: '', title: 'a-tg-b' }, { heads: none, cfg: owned }))
      .toEqual({ icon: 'C:\\ico\\exp-own.ico', overlay: 'C:\\ico\\telegram.ico' });
  });

  it('владелец тоже по точному совпадению: чужого предка не ищем', () => {
    expect(iconFor({ sessionId: 's', cwd: '/p/x', projectCwd: '/p/exp/', title: 'a-tg-b' }, { heads: none, cfg: owned }))
      .toEqual({ icon: '', overlay: '' });
  });
});

describe('iconFor: значок вендора (windowIcons.vendorBadges)', () => {
  const GPT = 'C:\\images\\ico\\chatgpt.ico';
  const CO = 'C:\\images\\ico\\coord-badge.ico';
  const PF = 'C:\\images\\ico\\planfix.ico';
  const withVendor = mergeClaudeWtConfig({
    ...cfg,
    windowIcons: { ...cfg.windowIcons, vendorBadges: { codex: GPT }, badges: [{ match: '-codex$', icon: CO }] },
    projects: [...cfg.projects, { name: 'tg', cwd: '/p/tg', badges: [{ match: '.', icon: PF }] }],
  });

  it('строка codex и agy получает значок вендора, иконка окна — прежняя (проекта)', () => {
    expect(iconFor({ sessionId: 'x', cwd: '/p/own', title: 'bus-smoke', vendor: 'codex' }, { heads: new Set(), cfg: withVendor }))
      .toEqual({ icon: 'D:\\pics\\own.png', overlay: GPT });
    const withAgy = mergeClaudeWtConfig({ ...withVendor, windowIcons: { ...withVendor.windowIcons, vendorBadges: { codex: GPT, agy: CO } } });
    expect(iconFor({ sessionId: 'a', cwd: '/p/own', title: 'agy-adopt', vendor: 'agy' }, { heads: new Set(), cfg: withAgy }))
      .toEqual({ icon: 'D:\\pics\\own.png', overlay: CO });
  });

  it('вендор выше общих правил, значка head и проектных badges', () => {
    const heads = new Set(['x']);
    expect(iconFor({ sessionId: 'x', cwd: '/p/tg', title: 'bus-smoke-codex', vendor: 'codex' }, { heads, cfg: withVendor }).overlay).toBe(GPT);
    expect(iconFor({ sessionId: 'y', cwd: '/p/tg', title: 'tg-codex', vendor: 'codex' }, { heads: new Set(), cfg: withVendor }).overlay).toBe(GPT);
    const iconHead = mergeClaudeWtConfig({ ...withVendor, windowIcons: { ...withVendor.windowIcons, headMode: 'icon' } });
    expect(iconFor({ sessionId: 'x', cwd: '/p/tg', title: 'a', vendor: 'codex' }, { heads, cfg: iconHead }))
      .toEqual({ icon: BUILTIN_HEAD_ICON, overlay: GPT });
  });

  it('без ключа vendorBadges или без записи вендора — как раньше, путь в коде не зашит', () => {
    expect(iconFor({ sessionId: 'x', cwd: '/p/own', title: 'a', vendor: 'codex' }, { heads: new Set(), cfg }))
      .toEqual({ icon: 'D:\\pics\\own.png', overlay: '' });
    const other = mergeClaudeWtConfig({ windowIcons: { vendorBadges: { gemini: GPT } } });
    expect(iconFor({ sessionId: 'x', cwd: '', title: 'a', vendor: 'codex' }, { heads: new Set(), cfg: other }).overlay).toBe('');
  });

  it('строки Claude (без vendor) не меняются: общее правило, head, проект — как без ключа', () => {
    const without = mergeClaudeWtConfig({ ...withVendor, windowIcons: { ...withVendor.windowIcons, vendorBadges: {} } });
    const cases = [
      [{ sessionId: 's', cwd: '/p/own', title: 'x-codex' }, new Set()],
      [{ sessionId: 'h', cwd: '/p/own', title: 'boss' }, new Set(['h'])],
      [{ sessionId: 's', cwd: '/p/tg', title: 'tg-1' }, new Set()],
      [{ sessionId: 's', cwd: '/p/home', title: 'plain' }, new Set()],
    ];
    for (const [s, heads] of cases) {
      expect(iconFor(s, { heads, cfg: withVendor })).toEqual(iconFor(s, { heads, cfg: without }));
    }
  });

  it('mergeClaudeWtConfig: vendorBadges — только непустые строки, не объект — пусто', () => {
    expect(mergeClaudeWtConfig({ windowIcons: { vendorBadges: { codex: ' C:\\a.ico ', x: '', y: 3 } } }).windowIcons.vendorBadges)
      .toEqual({ codex: 'C:\\a.ico' });
    expect(mergeClaudeWtConfig({ windowIcons: { vendorBadges: ['a'] } }).windowIcons.vendorBadges).toEqual({});
    expect(mergeClaudeWtConfig({}).windowIcons.vendorBadges).toEqual({});
  });
});
