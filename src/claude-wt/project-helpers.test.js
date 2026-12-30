import { describe, it, expect } from 'vitest';
import {
  basenameOfCwd,
  agentLaunch, agentPromptLaunch, shellLaunch,
  codexCwdProblem,
  sessionNameFor,
  pickOpenProjectSession,
  parseCursorPoint,
  centerOnMonitor,
  escapeForSingleQuoted,
  planWtLaunch,
  planLaunchNew,
  normalizeProjects,
  normalizeProjectType,
  profileForTerminal,
  normalizeCommands,
  dockCommandsFor,
  normalizeDockSkills,
} from './project-helpers.js';
import { TERMINAL_DEFAULTS } from './terminal-helpers.js';

describe('basenameOfCwd', () => {
  it('returns the last path segment', () => {
    expect(basenameOfCwd('/home/popstas/projects/text/obsidian/ExpertizeMe')).toBe('ExpertizeMe');
    expect(basenameOfCwd('/p/home/')).toBe('home');
  });

  it('returns empty for missing paths', () => {
    expect(basenameOfCwd('')).toBe('');
    expect(basenameOfCwd('/')).toBe('');
  });
});

function s(over) {
  return {
    id: 'x',
    open: true,
    cwd: '/p/home',
    focusedAt: 0,
    lastActivity: 0,
    windowId: 1,
    ...over,
  };
}

describe('pickOpenProjectSession', () => {
  it('returns null when cwd is empty or there are no open matches', () => {
    expect(pickOpenProjectSession([s()], '')).toBe(null);
    expect(pickOpenProjectSession([s({ open: false })], '/p/home')).toBe(null);
    expect(pickOpenProjectSession([s({ cwd: '/other' })], '/p/home')).toBe(null);
    expect(pickOpenProjectSession([], '/p/home')).toBe(null);
  });

  it('picks the open session with the highest focusedAt', () => {
    const a = s({ id: 'a', focusedAt: 10, lastActivity: 100, windowId: 11 });
    const b = s({ id: 'b', focusedAt: 50, lastActivity: 1, windowId: 22 });
    expect(pickOpenProjectSession([a, b], '/p/home').id).toBe('b');
  });

  it('breaks focusedAt ties with lastActivity', () => {
    const a = s({ id: 'a', focusedAt: 10, lastActivity: 5 });
    const b = s({ id: 'b', focusedAt: 10, lastActivity: 9 });
    expect(pickOpenProjectSession([a, b], '/p/home').id).toBe('b');
  });

  it('ignores closed sessions even with a higher focusedAt', () => {
    const closed = s({ id: 'old', open: false, focusedAt: 99, lastActivity: 99 });
    const open = s({ id: 'live', focusedAt: 1, lastActivity: 1 });
    expect(pickOpenProjectSession([closed, open], '/p/home').id).toBe('live');
  });
});

describe('escapeForSingleQuoted', () => {
  it('leaves plain paths alone', () => {
    expect(escapeForSingleQuoted('/home/popstas/p')).toBe('/home/popstas/p');
  });

  it('escapes single quotes for bash single-quoted strings', () => {
    expect(escapeForSingleQuoted("it's")).toBe("it'\\''s");
  });
});

describe('planWtLaunch', () => {
  it('substitutes id/cwd/name and applies profile', () => {
    expect(planWtLaunch({
      launch: {
        command: 'wt.exe',
        args: ['-w', '-1', 'ssh', '-t', "ccfzf --session {id} --cwd '{cwd}' --name '{name}'"],
      },
      vars: { id: 'a1', cwd: "/p/it's", name: "n'm" },
      profile: 'home',
    })).toEqual({
      command: 'wt.exe',
      args: [
        '-w', '-1', '-p', 'home', 'ssh', '-t',
        "ccfzf --session a1 --cwd '/p/it'\\''s' --name 'n'\\''m'",
      ],
    });
  });
});

describe('planWtLaunch: переменные session-new', () => {
  it('подставляет sessionId/promptFile/permissionMode/head/headId с экранированием', () => {
    const out = planWtLaunch({
      launch: { args: ['ssh', "x '{sessionId}' '{promptFile}' '{permissionMode}' '{head}' '{headId}'"] },
      vars: { sessionId: 'u-1', promptFile: "/tmp/it's.md", permissionMode: 'auto', head: 'boss', headId: 'h-1' },
      terminal: { command: 'wt.exe', args: [] },
    });
    expect(out.args).toEqual(['ssh', "x 'u-1' '/tmp/it'\\''s.md' 'auto' 'boss' 'h-1'"]);
  });

  // Корень каталогов детей для обёртки (контракт с ccfzf 12.11): переменная
  // окружения, семь позиционных аргументов не меняются.
  it('{childCwdRoot} подставляется и экранируется, пусто — пустая строка', () => {
    const launch = { args: ['ssh', "exec env CCFZF_CHILD_CWD_ROOT='{childCwdRoot}' x"] };
    const terminal = { command: 'wt.exe', args: [] };
    expect(planWtLaunch({ launch, terminal, vars: { childCwdRoot: '/home/popstas/projects' } }).args)
      .toEqual(['ssh', "exec env CCFZF_CHILD_CWD_ROOT='/home/popstas/projects' x"]);
    expect(planWtLaunch({ launch, terminal, vars: {} }).args)
      .toEqual(['ssh', "exec env CCFZF_CHILD_CWD_ROOT='' x"]);
  });
});

describe('planWtLaunch с реестром терминалов', () => {
  const launch = { args: ['ssh', '-t', 'host', 'ccfzf --session {id}'] };

  it('складывает терминал, его аргументы и хвост', () => {
    const out = planWtLaunch({
      launch,
      vars: { id: 's1' },
      terminal: { command: 'wezterm-gui.exe', args: ['start', '--'] },
    });
    expect(out.command).toBe('wezterm-gui.exe');
    expect(out.args).toEqual(['start', '--', 'ssh', '-t', 'host', 'ccfzf --session s1']);
  });

  it('профильные аргументы встают между терминалом и хвостом', () => {
    const out = planWtLaunch({
      launch,
      vars: { id: 's1' },
      profile: 'Site',
      terminal: { command: 'wt.exe', args: ['-w', '-1'], profileArgs: ['-p', '{profile}'] },
    });
    expect(out.args).toEqual(['-w', '-1', '-p', 'Site', 'ssh', '-t', 'host', 'ccfzf --session s1']);
  });

  it('пустой профиль профильных аргументов не даёт', () => {
    const out = planWtLaunch({
      launch,
      vars: { id: 's1' },
      profile: '',
      terminal: { command: 'wt.exe', args: ['-w', '-1'], profileArgs: ['-p', '{profile}'] },
    });
    expect(out.args).toEqual(['-w', '-1', 'ssh', '-t', 'host', 'ccfzf --session s1']);
  });

  it('терминал без profileArgs профиль молча роняет, а не подставляет чужой флаг', () => {
    const out = planWtLaunch({
      launch,
      vars: { id: 's1' },
      profile: 'Site',
      terminal: { command: 'wezterm-gui.exe', args: ['start', '--'] },
    });
    expect(out.args).toEqual(['start', '--', 'ssh', '-t', 'host', 'ccfzf --session s1']);
  });

  it('{profileB64} подставляет base64 профиля', () => {
    const plan = planWtLaunch({ launch: { args: ['ssh', "printf X '{profileB64}'"] }, profile: 'home',
      terminal: TERMINAL_DEFAULTS.wezterm });
    expect(plan.args.at(-1)).toBe("printf X 'aG9tZQ=='");
  });

  it('{profileB64} кодирует UTF-8, а не latin1', () => {
    const plan = planWtLaunch({ launch: { args: ["'{profileB64}'"] }, profile: 'дом',
      terminal: TERMINAL_DEFAULTS.wezterm });
    expect(plan.args.at(-1)).toBe(`'${Buffer.from('дом', 'utf8').toString('base64')}'`);
  });

  it('пустой профиль даёт пустой {profileB64}', () => {
    for (const profile of ['', undefined]) {
      const plan = planWtLaunch({ launch: { args: ['ssh', "printf X '{profileB64}'"] }, profile,
        terminal: TERMINAL_DEFAULTS.wezterm });
      expect(plan.args.at(-1)).toBe("printf X ''");
    }
  });

  it('{profileB64} работает и на старой дороге без реестра', () => {
    const out = planWtLaunch({ launch: { command: 'wt.exe', args: ['ssh', "x '{profileB64}'"] }, profile: 'home' });
    expect(out.args.at(-1)).toBe("x 'aG9tZQ=='");
  });

  // Анти-цель 1 дизайна WezTerm: при terminal: wt ничего не меняется.
  // Шаблоны — из config.example.yaml, ожидание — вывод до появления {profileB64}.
  it('wt без {profileB64} в шаблоне — прежние args', () => {
    const host = ['ssh', '-A', 'popstas@pc-virt.popstas.pro', '-t'];
    const restore = planWtLaunch({
      launch: { args: [...host, 'ccfzf --session {id} --kiosk'] },
      vars: { id: 's1' }, profile: 'home', terminal: TERMINAL_DEFAULTS.wt,
    });
    expect(restore).toEqual({
      command: 'wt.exe',
      args: ['-w', '-1', '-p', 'home', ...host, 'ccfzf --session s1 --kiosk'],
    });
    const fresh = planLaunchNew({
      launchNew: { args: [...host, `exec $SHELL -ic 'cd -- "$1" && exec claude -n "$2"' claude-wt '{cwd}' '{name}'`] },
      cwd: '/p/home', name: 'home', profile: 'home', terminal: TERMINAL_DEFAULTS.wt,
    });
    expect(fresh).toEqual({
      command: 'wt.exe',
      args: ['-w', '-1', '-p', 'home', ...host, `exec $SHELL -ic 'cd -- "$1" && exec claude -n "$2"' claude-wt '/p/home' 'home'`],
    });
  });

  it('без terminal работает по-старому — команда из launch', () => {
    const out = planWtLaunch({
      launch: { command: 'wt.exe', args: ['-w', '-1', 'ssh', '{id}'] },
      vars: { id: 's1' },
      profile: 'Site',
    });
    expect(out.command).toBe('wt.exe');
    expect(out.args).toEqual(['-w', '-1', '-p', 'Site', 'ssh', 's1']);
  });
});

describe('planLaunchNew', () => {
  const launchNew = {
    command: 'wt.exe',
    args: ['ssh', '-t', "cd '{cwd}' && exec claude -n '{name}'"],
  };

  it('substitutes cwd and name into every arg', () => {
    expect(planLaunchNew({ launchNew, cwd: '/p/home', name: 'home' })).toEqual({
      command: 'wt.exe',
      args: ['ssh', '-t', "cd '/p/home' && exec claude -n 'home'"],
    });
  });

  it('escapes quotes inside substituted values', () => {
    const out = planLaunchNew({ launchNew, cwd: "/p/it's", name: "n'm" });
    expect(out.args[2]).toBe("cd '/p/it'\\''s' && exec claude -n 'n'\\''m'");
  });

  it('applies a WT profile after substitution', () => {
    expect(planLaunchNew({
      launchNew: {
        command: 'wt.exe',
        args: ['-w', '-1', 'ssh', '-t', "cd '{cwd}' && exec claude -n '{name}'"],
      },
      cwd: '/p/home',
      name: 'home',
      profile: 'home',
    })).toEqual({
      command: 'wt.exe',
      args: ['-w', '-1', '-p', 'home', 'ssh', '-t', "cd '/p/home' && exec claude -n 'home'"],
    });
  });

  it('strips a baked-in -p when profile is empty', () => {
    expect(planLaunchNew({
      launchNew: {
        command: 'wt.exe',
        args: ['-w', '-1', '-p', 'popstas', 'ssh'],
      },
      cwd: '/p',
      name: 'x',
      profile: '',
    }).args).toEqual(['-w', '-1', 'ssh']);
  });
});

describe('normalizeProjects', () => {
  it('keeps complete entries and drops incomplete ones', () => {
    expect(normalizeProjects([
      { name: 'home', cwd: '/p/home', hotkey: 'Ctrl+F11', profile: 'home' },
      { name: 'silent', cwd: '/p/silent', profile: '  ' },
      { name: 'x' },
      null,
    ])).toEqual([
      { name: 'home', cwd: '/p/home', hotkey: 'Ctrl+F11', profile: 'home' },
      { name: 'silent', cwd: '/p/silent', profile: '' },
    ]);
  });
});

describe('normalizeProjects — тип проекта', () => {
  it('тип обрезается и приводится к нижнему регистру', () => {
    expect(normalizeProjects([{ name: 'a', cwd: '/p/a', type: ' Work ' }])).toEqual([{ name: 'a', cwd: '/p/a', type: 'work' }]);
  });

  it('пустой и нестроковый тип — поля нет', () => {
    expect(normalizeProjects([
      { name: 'a', cwd: '/p/a', type: '' },
      { name: 'b', cwd: '/p/b', type: '   ' },
      { name: 'c', cwd: '/p/c', type: 7 },
    ])).toEqual([{ name: 'a', cwd: '/p/a' }, { name: 'b', cwd: '/p/b' }, { name: 'c', cwd: '/p/c' }]);
  });
});

describe('normalizeProjectType', () => {
  it('строка — обрезанная в нижнем регистре, прочее — пусто', () => {
    expect(normalizeProjectType(' Home ')).toBe('home');
    expect(normalizeProjectType('')).toBe('');
    expect(normalizeProjectType(null)).toBe('');
    expect(normalizeProjectType(undefined)).toBe('');
    expect(normalizeProjectType(1)).toBe('');
  });
});

describe('profileForTerminal', () => {
  const cfg = {
    profile: 'Global',
    projects: [
      { name: 'site', cwd: 'D:\\p\\site', profiles: { wt: 'Site', iterm2: 'SiteMac' } },
      { name: 'old', cwd: 'D:\\p\\old', profile: 'Old' },
    ],
  };

  it('берёт профиль по имени терминала', () => {
    expect(profileForTerminal('D:\\p\\site', 'wt', cfg)).toBe('Site');
  });

  // Профиль wt — это ещё и имя проекта для удалённой стороны: по нему
  // {profileB64} красит окно WezTerm. Поэтому терминал без своей записи в карте
  // получает профиль wt, а не пустоту. Флага `-p` он от этого не получит:
  // флаг приходит из profileArgs терминала, а у WezTerm их нет.
  it('у терминала без профиля в карте — профиль wt проекта', () => {
    expect(profileForTerminal('D:\\p\\site', 'wezterm', cfg)).toBe('Site');
  });

  it('старое плоское поле profile читается как профиль wt', () => {
    expect(profileForTerminal('D:\\p\\old', 'wt', cfg)).toBe('Old');
    expect(profileForTerminal('D:\\p\\old', 'wezterm', cfg)).toBe('Old');
  });

  it('незнакомый каталог получает глобальный профиль', () => {
    expect(profileForTerminal('D:\\p\\nope', 'wt', cfg)).toBe('Global');
    expect(profileForTerminal('D:\\p\\nope', 'wezterm', cfg)).toBe('Global');
  });

  it('wezterm без profiles берёт профиль wt проекта', () => {
    const c = { profile: 'popstas', projects: [{ cwd: '/p/home', profile: 'home' }] };
    expect(profileForTerminal('/p/home', 'wezterm', c)).toBe('home');
  });

  it('wezterm вне проектов берёт cfg.profile', () => {
    expect(profileForTerminal('/p/other', 'wezterm', { profile: 'popstas', projects: [] })).toBe('popstas');
  });

  it('profiles.wezterm главнее, пустой — явный отказ', () => {
    const c = { profile: 'popstas', projects: [{ cwd: '/p/x', profile: 'home', profiles: { wezterm: '' } }] };
    expect(profileForTerminal('/p/x', 'wezterm', c)).toBe('');
    const named = { projects: [{ cwd: '/p/x', profile: 'home', profiles: { wezterm: 'Other' } }] };
    expect(profileForTerminal('/p/x', 'wezterm', named)).toBe('Other');
  });

  it('отказ проекта от профиля wt распространяется на терминал без своей записи', () => {
    const c = { profile: 'popstas', projects: normalizeProjects([{ name: 'x', cwd: '/p/x', profiles: { wt: '' } }]) };
    expect(profileForTerminal('/p/x', 'wezterm', c)).toBe('');
  });

  it('явно пустой плоский profile — отказ проекта, а не сигнал взять глобальный', () => {
    // До этого фикса profileForTerminal давал 'popstas', потому что пустая
    // строка проваливалась мимо проверки на непустоту прямиком к глобальному
    // конфигу.
    const silentCfg = { profile: 'popstas', projects: [{ cwd: '/p/silent', profile: '' }] };
    expect(profileForTerminal('/p/silent', 'wt', silentCfg)).toBe('');
  });

  it('явно пустая запись в карте profiles — тоже отказ, даже при заданном плоском profile', () => {
    // Через normalizeProjects, а не сырым объектом: непройденный нормализацией
    // конфиг в проде не бывает, а зелёный тест на нём проверял бы не то
    // поведение.
    const mapCfg = {
      profile: 'Global',
      projects: normalizeProjects([{ name: 'x', cwd: 'D:\\p\\x', profile: 'Flat', profiles: { wt: '' } }]),
    };
    expect(profileForTerminal('D:\\p\\x', 'wt', mapCfg)).toBe('');
  });

  it('явно пустая запись без плоского profile — тоже отказ, а не глобальный профиль', () => {
    // Второй перекошенный случай из того же ревью: без плоского profile
    // карта из одной пустой записи выбрасывалась normalizeProjects целиком,
    // и отказ терялся вовсе — profileForTerminal падал к cfg.profile.
    const mapCfg = {
      profile: 'Global',
      projects: normalizeProjects([{ name: 'y', cwd: 'D:\\p\\y', profiles: { wt: '' } }]),
    };
    expect(profileForTerminal('D:\\p\\y', 'wt', mapCfg)).toBe('');
  });
});

describe('normalizeProjects и карта профилей', () => {
  it('карта profiles переживает нормализацию', () => {
    const [p] = normalizeProjects([{ name: 'a', cwd: 'C:\\a', profiles: { wt: 'A', wezterm: 'B' } }]);
    expect(p.profiles).toEqual({ wt: 'A', wezterm: 'B' });
  });

  it('мусор в profiles выбрасывается, а запись остаётся', () => {
    const [p] = normalizeProjects([{ name: 'a', cwd: 'C:\\a', profiles: { wt: 5, ok: 'yes' } }]);
    expect(p.profiles).toEqual({ ok: 'yes' });
  });

  it('явно пустая запись в карте — тоже отказ, а не повод выбросить всю карту', () => {
    // Регрессия ревью: normalizeProjects судила по непустоте значения после
    // trim, и карта из одной пустой записи пропадала целиком — {wt: ''}
    // превращался в {} вместе с самим explicit-отказом.
    const [p] = normalizeProjects([{ name: 'a', cwd: 'C:\\a', profiles: { wt: '' } }]);
    expect(p.profiles).toEqual({ wt: '' });
  });
});

describe('sessionNameFor', () => {
  it('обычная просьба берёт имя каталога', () => {
    // Так же назвал бы сессию ccfzf (`claude -n <basename>`), и по этому же
    // имени openClaudeProject ищет открытое окно по заголовку.
    expect(sessionNameFor({ cwd: '/p/site', name: 'что угодно' })).toBe('site');
  });

  it('просьба «заведи ещё одну» берёт имя из тела', () => {
    // basename там занят открытой сессией, и уникальное имя посчитал пикер.
    expect(sessionNameFor({ cwd: '/p/site', name: 'site-2', reuseOpen: false })).toBe('site-2');
  });

  it('без имени в теле остаётся каталог — в обоих случаях', () => {
    expect(sessionNameFor({ cwd: '/p/site', reuseOpen: false })).toBe('site');
    expect(sessionNameFor({ cwd: '/p/site' })).toBe('site');
  });

  it('без каталога остаётся имя — иначе сессия была бы безымянной', () => {
    // Безымянную сессию оконный трекер не найдёт по заголовку вовсе.
    expect(sessionNameFor({ cwd: '', name: 'site-2' })).toBe('site-2');
  });
});

describe('parseCursorPoint', () => {
  it('берёт точку, включая нуль и минус', () => {
    // Начало координат у главного монитора: экран слева от него весь в минусе,
    // и отбрось мы отрицательные, галка не работала бы ровно на той половине
    // стола, ради которой её и заводили.
    expect(parseCursorPoint({ x: 2560, y: 300 })).toEqual({ x: 2560, y: 300, noAutoplace: false });
    expect(parseCursorPoint({ x: -1920, y: 0 })).toEqual({ x: -1920, y: 0, noAutoplace: false });
  });

  it('просьба «не расставлять» едет внутри точки', () => {
    // Ctrl на строке пикера. Внутри точки, а не рядом с ней: пометку ставит та
    // же дорога, какой ставится окно по курсору, и без точки просьба не значила
    // бы ничего. Ложь по умолчанию — забытый аргумент обязан выключать
    // оговорку, а не включать её.
    expect(parseCursorPoint({ x: 10, y: 20 }, { noAutoplace: true }))
      .toEqual({ x: 10, y: 20, noAutoplace: true });
    expect(parseCursorPoint({ x: 10, y: 20 }, { noAutoplace: 'yes' }).noAutoplace).toBe(false);
    expect(parseCursorPoint({ x: 10, y: 20 }, {}).noAutoplace).toBe(false);
    // Точки нет — и просьбы нет: ставить нечего, помечать нечего.
    expect(parseCursorPoint(null, { noAutoplace: true })).toBe(null);
  });

  it('мусор из чужого тела не доезжает до setBounds', () => {
    // Тело пишет пикер на другой машине. Строка или NaN здесь означали бы окно,
    // поставленное неизвестно куда, и сказать об этом было бы некому: ответа у
    // публикации нет.
    expect(parseCursorPoint({ x: '10', y: 20 })).toBe(null);
    expect(parseCursorPoint({ x: NaN, y: 20 })).toBe(null);
    expect(parseCursorPoint({ x: Infinity, y: 0 })).toBe(null);
    expect(parseCursorPoint({ x: 10 })).toBe(null);
    expect(parseCursorPoint(null)).toBe(null);
    expect(parseCursorPoint('10,20')).toBe(null);
    expect(parseCursorPoint(undefined)).toBe(null);
  });
});

describe('centerOnMonitor', () => {
  it('ставит окно посреди названного экрана, а не в углу', () => {
    // Угол — место, куда уже мог встать прошлый терминал, и стопка окон друг на
    // друге читается как «ничего не открылось».
    expect(centerOnMonitor({ x: 0, y: 0, width: 1920, height: 1080 }, { width: 920, height: 580 }))
      .toEqual({ x: 500, y: 250 });
  });

  it('второй монитор начинается там, где начинается', () => {
    expect(centerOnMonitor({ x: 1920, y: 0, width: 2560, height: 1440 }, { width: 1000, height: 800 }))
      .toEqual({ x: 1920 + 780, y: 320 });
    // И слева от главного — тоже: координаты там отрицательные.
    expect(centerOnMonitor({ x: -1920, y: 0, width: 1920, height: 1080 }, { width: 920, height: 580 }))
      .toEqual({ x: -1920 + 500, y: 250 });
  });

  it('окно больше экрана прижимается к его началу, а не уезжает за край', () => {
    // За краем у окна терминала нечего хватать мышью.
    expect(centerOnMonitor({ x: 0, y: 0, width: 1920, height: 1080 }, { width: 2400, height: 1200 }))
      .toEqual({ x: 0, y: 0 });
  });
});

describe('agentLaunch', () => {
  it('выводит шаблон из launch: --session {id} → --codex-new \'{cwd}\', остальное как было', () => {
    const cfg = { launch: { args: ['ssh', '-A', 'popstas@pc-virt.popstas.pro', '-t', 'ccfzf --session {id} --kiosk'] } };
    expect(agentLaunch(cfg, 'codex')).toEqual({
      args: ['ssh', '-A', 'popstas@pc-virt.popstas.pro', '-t', "ccfzf --codex-new '{cwd}' --kiosk"],
    });
    // Исходный launch не тронут.
    expect(cfg.launch.args.at(-1)).toBe('ccfzf --session {id} --kiosk');
  });

  it('свой launchCodex главнее, пустой — не считается', () => {
    const own = { args: ['x', '{cwd}'] };
    expect(agentLaunch({ launchCodex: own, launch: { args: ['ccfzf --session {id}'] } }, 'codex')).toBe(own);
    expect(agentLaunch({ launchCodex: { args: [] }, launch: { args: ['ccfzf --session {id}'] } }, 'codex').args)
      .toEqual(["ccfzf --codex-new '{cwd}'"]);
  });

  it('вывести не из чего — null', () => {
    expect(agentLaunch({ launch: { args: ['ssh', 'claude --resume {id}'] } }, 'codex')).toBe(null);
    expect(agentLaunch({}, 'codex')).toBe(null);
  });

  it('agy — тот же вывод со своим флагом и своим блоком', () => {
    const cfg = { launch: { args: ['ccfzf --session {id} --kiosk'] } };
    expect(agentLaunch(cfg, 'agy').args).toEqual(["ccfzf --agy-new '{cwd}' --kiosk"]);
    const own = { args: ['x', '{cwd}'] };
    expect(agentLaunch({ ...cfg, launchAgy: own }, 'agy')).toBe(own);
  });

  it('агент без openNew — null', () => {
    const cfg = { launch: { args: ['ccfzf --session {id}'] } };
    expect(agentLaunch(cfg, 'claude')).toBe(null);
    expect(agentLaunch(cfg, 'zzz')).toBe(null);
  });
});

describe('agentPromptLaunch', () => {
  const cfg = { launch: { args: ['ssh', '-t', 'host', 'ccfzf --session {id} --kiosk'] } };

  it.each(['codex', 'agy'])('%s: имя и промпт за каталогом, остальное как у нового агента', (id) => {
    expect(agentPromptLaunch(cfg, id).args).toEqual([
      'ssh', '-t', 'host', `ccfzf --${id}-new '{cwd}' --name '{name}' --prompt-b64 {promptB64} --kiosk`,
    ]);
  });

  it('свой блок другой формы и агент без openNew - null', () => {
    expect(agentPromptLaunch({ ...cfg, launchCodex: { args: ['ssh', "codex-here '{cwd}'"] } }, 'codex')).toBe(null);
    expect(agentPromptLaunch(cfg, 'claude')).toBe(null);
    expect(agentPromptLaunch({}, 'agy')).toBe(null);
  });
});

describe('shellLaunch', () => {
  const SHELL = `exec $SHELL -ic 'cd -- "$1" && exec $SHELL -i' claude-wt '{cwd}'`;

  it('выводит шаблон из launch: ccfzf --session {id} --kiosk → шелл в {cwd}, профиль и ssh как были', () => {
    const cfg = { launch: { args: ['ssh', '-A', 'h', '-t', "printf '%s' '{profileB64}' && ccfzf --session {id} --kiosk"] } };
    expect(shellLaunch(cfg)).toEqual({ args: ['ssh', '-A', 'h', '-t', `printf '%s' '{profileB64}' && ${SHELL}`] });
    expect(cfg.launch.args.at(-1)).toContain('ccfzf --session {id}');
  });

  it('без --kiosk тоже; $1 и $SHELL не съедены заменой', () => {
    expect(shellLaunch({ launch: { args: ['ccfzf --session {id}'] } }).args).toEqual([SHELL]);
  });

  it('свой launchShell главнее, пустой не считается; вывести не из чего — null', () => {
    const own = { args: ['x', '{cwd}'] };
    expect(shellLaunch({ launchShell: own, launch: { args: ['ccfzf --session {id}'] } })).toBe(own);
    expect(shellLaunch({ launchShell: { args: [] }, launch: { args: ['ccfzf --session {id}'] } }).args).toEqual([SHELL]);
    expect(shellLaunch({ launch: { args: ['claude --resume {id}'] } })).toBe(null);
  });
});

describe('codexCwdProblem', () => {
  it('абсолютный путь ssh-стороны проходит', () => {
    expect(codexCwdProblem('/home/popstas/projects/js/windows11-manager')).toBe('');
    expect(codexCwdProblem("/p/it's here")).toBe('');
  });

  it.each([[undefined], [42], [''], ['  '], ['C:\\x'], ['rel'], ['/a;b'], ['/a\nb'], ['/a\u0007'], ['/' + 'a'.repeat(1100)]])(
    '%j — отказ', (cwd) => {
      expect(codexCwdProblem(cwd)).not.toBe('');
    },
  );
});

describe('normalizeCommands: команды на клавишах ответов доски', () => {
  it('не массив — пусто', () => {
    for (const raw of [undefined, null, 'x', {}, 5]) expect(normalizeCommands(raw)).toEqual([]);
  });

  it('обрезает пробелы и отбрасывает мусор', () => {
    expect(normalizeCommands([
      { label: ' log ', text: ' /worklog ' },
      null, 'brs', [], { label: '', text: '/x' }, { label: 'x', text: '   ' },
      { label: 5, text: '/x' }, { label: 'x' }, { text: '/x' },
    ])).toEqual([{ label: 'log', text: '/worklog' }]);
  });

  it('управляющие символы отбрасывают элемент: внутри вставки они отправили бы ввод', () => {
    const bad = ['/a\r', '/a\nb', '/a\u001b[201~\r', '/a\u007f', '/a\tb', '\u0003'];
    expect(normalizeCommands(bad.map((text) => ({ label: 'x', text })))).toEqual([]);
    expect(normalizeCommands([{ label: 'a\rb', text: '/ok' }])).toEqual([]);
  });
});

describe('normalizeProjects: commands', () => {
  const base = { name: 'home', cwd: '/home' };

  it('чистит commands проекта', () => {
    const [p] = normalizeProjects([{ ...base, commands: [{ label: 'log', text: '/worklog' }, { label: '', text: '/x' }] }]);
    expect(p.commands).toEqual([{ label: 'log', text: '/worklog' }]);
  });

  it('пустой или сплошь мусорный список — ключа нет', () => {
    for (const commands of [[], [{ label: '', text: '' }], 'x']) {
      const [p] = normalizeProjects([{ ...base, commands }]);
      expect(p).not.toHaveProperty('commands');
    }
  });
});

describe('dockCommandsFor: список доски для проекта сессии', () => {
  const cmd = (label, text, extra = {}) => ({ label, text, ...extra });
  const common = [cmd('brs', '/brainstorming'), cmd('head', '/head-session auto coord'), cmd('compact', '/compact')];
  const cfg = {
    dockCommands: common,
    projects: [
      { name: 'home', cwd: '/home', commands: [cmd('log', '/worklog'), cmd('close', '/close-task')] },
      { name: 'plain', cwd: '/plain' },
    ],
  };
  const labels = (list) => list.map((c) => c.label).join(' ');
  const full = { contextPct: 50 };

  it('команды проекта первыми, общие за ними', () => {
    expect(labels(dockCommandsFor('/home', cfg, full))).toBe('log close brs head compact');
  });

  it('проект без commands и чужой каталог — только общие', () => {
    expect(dockCommandsFor('/plain', cfg, full)).toEqual(common);
    expect(dockCommandsFor('/home/sub', cfg, full)).toEqual(common);
    expect(dockCommandsFor('', cfg, full)).toEqual(common);
  });

  it('дубль по text убирается, остаётся первое вхождение', () => {
    const dup = { ...cfg, projects: [{ name: 'h', cwd: '/h', commands: [cmd('c', '/compact'), cmd('log', '/worklog')] }] };
    expect(labels(dockCommandsFor('/h', dup, full))).toBe('c log brs head');
  });

  it('без настроек — пусто', () => {
    expect(dockCommandsFor('/home', {})).toEqual([]);
  });

  it('элемент без новых полей виден в обеих фазах и без фазы', () => {
    for (const phase of ['start', 'done', undefined]) {
      expect(labels(dockCommandsFor('/home', cfg, { ...full, phase }))).toBe('log close brs head compact');
    }
  });

  it('when: start и done — только в своей фазе', () => {
    const phased = {
      dockCommands: [cmd('brs', '/brainstorming', { when: 'start' }), cmd('log', '/worklog', { when: 'done' }), cmd('x', '/x')],
    };
    expect(labels(dockCommandsFor('', phased, { phase: 'start' }))).toBe('brs x');
    expect(labels(dockCommandsFor('', phased, { phase: 'done' }))).toBe('log x');
  });

  it('/compact — только при контексте от 15%, ноль (нет данных) прячет', () => {
    expect(labels(dockCommandsFor('/plain', cfg, { contextPct: 14 }))).toBe('brs head');
    expect(labels(dockCommandsFor('/plain', cfg, { contextPct: 15 }))).toBe('brs head compact');
    expect(labels(dockCommandsFor('/plain', cfg, {}))).toBe('brs head');
  });

  it('minContext в элементе главнее правила /compact и работает для любой команды', () => {
    const own = { dockCommands: [cmd('compact', '/compact', { minContext: 0 }), cmd('big', '/big', { minContext: 40 })] };
    expect(labels(dockCommandsFor('', own, { contextPct: 5 }))).toBe('compact');
    expect(labels(dockCommandsFor('', own, { contextPct: 40 }))).toBe('compact big');
  });

  it('/sess2task прячется при задаче; hideWithTask: false в элементе — нет', () => {
    const s2t = { dockCommands: [cmd('s2t', '/sess2task'), cmd('x', '/x', { hideWithTask: true })] };
    expect(labels(dockCommandsFor('', s2t, { hasTask: false }))).toBe('s2t x');
    expect(labels(dockCommandsFor('', s2t, { hasTask: true }))).toBe('');
    const keep = { dockCommands: [cmd('s2t', '/sess2task', { hideWithTask: false })] };
    expect(labels(dockCommandsFor('', keep, { hasTask: true }))).toBe('s2t');
  });

  it('выученные — между закреплёнными и общими; подпись из конфига побеждает', () => {
    const learned = [cmd('worklog', '/worklog'), cmd('new-task', '/new-task'), cmd('brainstorming', '/brainstorming')];
    expect(labels(dockCommandsFor('/home', cfg, { ...full, learned }))).toBe('log close new-task brs head compact');
  });

  describe('slots: выученные — только на свободные места (вариант a)', () => {
    const phased = {
      dockCommands: [
        cmd('brs', '/brainstorming', { when: 'start' }), cmd('head', '/head', { when: 'start' }),
        cmd('compact', '/compact', { when: 'done' }),
      ],
      projects: [{
        name: 'home', cwd: '/h',
        commands: [cmd('log', '/worklog', { when: 'done' }), cmd('close', '/close-task', { when: 'done' }), cmd('s2t', '/sess2task', { when: 'done' })],
      }],
    };
    const ten = (prefix) => Array.from({ length: 10 }, (_, i) => cmd(`${prefix}${i}`, `/${prefix}${i}`));

    it('done: закреплённые, один выученный, compact', () => {
      expect(labels(dockCommandsFor('/h', phased, { phase: 'done', learned: ten('d'), contextPct: 40, slots: 5 })))
        .toBe('log close s2t d0 compact');
    });

    it('compact скрыт — его место у выученного; задача прячет s2t — ещё одно', () => {
      expect(labels(dockCommandsFor('/h', phased, { phase: 'done', learned: ten('d'), contextPct: 5, slots: 5 })))
        .toBe('log close s2t d0 d1');
      expect(labels(dockCommandsFor('/h', phased, { phase: 'done', learned: ten('d'), contextPct: 5, hasTask: true, slots: 5 })))
        .toBe('log close d0 d1 d2');
    });

    it('start: три выученных и общие brs head', () => {
      expect(labels(dockCommandsFor('/h', phased, { phase: 'start', learned: ten('s'), slots: 5 }))).toBe('s0 s1 s2 brs head');
    });

    it('мест меньше, чем закреплённых и общих, — выученных нет, лишнее режет доска', () => {
      expect(labels(dockCommandsFor('/h', phased, { phase: 'done', learned: ten('d'), contextPct: 40, slots: 3 })))
        .toBe('log close s2t compact');
    });

    it('выученный дубль видимой закреплённой отбрасывается и места не занимает', () => {
      const learned = [cmd('worklog', '/worklog'), cmd('d0', '/d0'), cmd('d1', '/d1')];
      expect(labels(dockCommandsFor('/h', phased, { phase: 'done', learned, contextPct: 40, slots: 5 })))
        .toBe('log close s2t d0 compact');
    });

    it('выученный дубль общей не занимает место', () => {
      const learned = [cmd('brainstorming', '/brainstorming'), cmd('x', '/x')];
      expect(labels(dockCommandsFor('/h', phased, { phase: 'start', learned, slots: 5 }))).toBe('x brs head');
    });
  });

  it('спрятанная закреплённая не уступает место выученной копии', () => {
    const pinned = { projects: [{ name: 'h', cwd: '/h', commands: [cmd('s2t', '/sess2task')] }] };
    const learned = [cmd('sess2task', '/sess2task')];
    expect(labels(dockCommandsFor('/h', pinned, { learned, hasTask: true }))).toBe('');
  });

  it('в выдаче только label и text', () => {
    const own = { dockCommands: [cmd('log', '/worklog', { when: 'done', minContext: 1, hideWithTask: true })] };
    expect(dockCommandsFor('', own, { phase: 'done', contextPct: 9 })).toEqual([{ label: 'log', text: '/worklog' }]);
  });
});

describe('normalizeCommands: when, minContext, hideWithTask', () => {
  it('старый {label, text} — как раньше, без новых ключей', () => {
    expect(normalizeCommands([{ label: 'log', text: '/worklog' }])).toEqual([{ label: 'log', text: '/worklog' }]);
  });

  it('when: start/done остаются, always и пусто — без ключа, чужое — элемент отброшен', () => {
    expect(normalizeCommands([
      { label: 'a', text: '/a', when: 'start' }, { label: 'b', text: '/b', when: 'done' },
      { label: 'c', text: '/c', when: 'always' }, { label: 'd', text: '/d', when: '' },
      { label: 'e', text: '/e', when: 'later' }, { label: 'f', text: '/f', when: 5 },
    ])).toEqual([
      { label: 'a', text: '/a', when: 'start' }, { label: 'b', text: '/b', when: 'done' },
      { label: 'c', text: '/c' }, { label: 'd', text: '/d' },
    ]);
  });

  it('minContext — число 0..100, hideWithTask — boolean, иначе ключа нет', () => {
    expect(normalizeCommands([
      { label: 'a', text: '/a', minContext: 15, hideWithTask: true },
      { label: 'b', text: '/b', minContext: '15', hideWithTask: 'yes' },
      { label: 'c', text: '/c', minContext: 101 },
      { label: 'd', text: '/d', minContext: -1, hideWithTask: false },
    ])).toEqual([
      { label: 'a', text: '/a', minContext: 15, hideWithTask: true },
      { label: 'b', text: '/b' }, { label: 'c', text: '/c' }, { label: 'd', text: '/d', hideWithTask: false },
    ]);
  });
});

describe('normalizeDockSkills: выученные скиллы из ccfzf', () => {
  const file = (projects, extra = {}) => ({ version: 1, generated: 1, projects, ...extra });

  it('проект → start/done, label и text, порядок как в файле', () => {
    expect(normalizeDockSkills(file({
      '/home': {
        start: [{ text: '/new-task', label: 'new-task', score: 3.2 }],
        done: [{ text: '/worklog', label: 'log', score: 5 }, { text: '/close-task', label: 'close', score: 1 }],
      },
    }))).toEqual({
      '/home': { start: [{ label: 'new-task', text: '/new-task' }], done: [{ label: 'log', text: '/worklog' }, { label: 'close', text: '/close-task' }] },
    });
  });

  it('чужая версия, не объект, без projects — пусто', () => {
    for (const raw of [null, 'x', [], {}, { version: 2, projects: {} }, file([])]) {
      expect(normalizeDockSkills(raw)).toEqual({});
    }
  });

  it('мусор в элементах отбрасывается, label по умолчанию — текст без /', () => {
    expect(normalizeDockSkills(file({
      '/p': {
        start: [{ text: '/a' }, { text: '' }, null, { text: '/b\r', label: 'b' }, { text: '/a', label: 'dup' }, { text: '/c', label: 'c\u0007' }],
        done: 'x',
      },
    }))).toEqual({ '/p': { start: [{ label: 'a', text: '/a' }, { label: 'c', text: '/c' }], done: [] } });
  });

  it('не больше 10 на фазу', () => {
    const many = Array.from({ length: 14 }, (_, i) => ({ text: `/s${i}`, label: `s${i}` }));
    expect(normalizeDockSkills(file({ '/p': { start: many } }))['/p'].start).toHaveLength(10);
  });
});
