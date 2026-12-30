import { describe, it, expect } from 'vitest';
import os from 'node:os';
import path from 'node:path';
import {
  WINDOWS_FILE_HEARTBEAT_MS,
  buildWindowsFile,
  windowsFingerprint,
  shouldWriteWindowsFile,
  signalPrint,
  shouldWriteSignal,
  signalPath, localWindowsFileName } from './windows-file-helpers.js';

const WINDOWS = [
  { id: 11, title: 'ccfzf-picker', sessionId: 'aaa', app: 'WindowsTerminal.exe' },
  { id: 12, title: 'shell', sessionId: null, app: 'WindowsTerminal.exe' },
  { id: 13, title: 'notes', sessionId: 'bbb', app: 'wezterm-gui.exe' },
];

const SLOTS = {
  aaa: { titles: ['ccfzf-picker'], desktop: 2, lastSeen: 1700, focusedAt: 1650, unreadAt: 1680 },
  bbb: { titles: ['notes'], desktop: null, lastSeen: 1690 },
  // Сессия, чьё окно закрыли: слот остался, окна нет.
  ccc: { titles: ['gone'], desktop: 1, lastSeen: 900 },
};

describe('buildWindowsFile', () => {
  it('publishes only sessions that have a window right now', () => {
    const out = buildWindowsFile({
      windows: WINDOWS, slots: SLOTS, host: 'pc', pid: 42, nowMs: 1_800_000,
    });
    expect(Object.keys(out.windows).sort()).toEqual(['aaa', 'bbb']);
  });

  it('takes the title from the window and the desktop from the slot', () => {
    const out = buildWindowsFile({
      windows: WINDOWS, slots: SLOTS, host: 'pc', pid: 42, nowMs: 1_800_000,
    });
    // У `aaa` нет границ: «не знаю» обязано читаться как «окно обычное» —
    // гашёная строка у открытого окна дороже, чем негашёная у свёрнутого.
    expect(out.windows.aaa).toEqual({
      title: 'ccfzf-picker', desktop: 2, lastSeen: 1700, focusedAt: 1650, unreadAt: 1680,
      app: 'WindowsTerminal.exe', pid: 0, icon: '', minimized: false, background: false,
      monitor: null, zone: null, slot: null,
    });
  });

  // Отметка «человек посмотрел на это окно» едет читателю на другой машине: у
  // него своей нет вовсе, а без неё его список продолжает звать к сессии, на
  // которую уже сходили.
  // Иконку решает служба (window-icons.json), здесь она только переписывается:
  // пикер рисует её перед заголовком строки.
  it('carries the window icon from the service map, empty when there is none', () => {
    const out = buildWindowsFile({
      windows: WINDOWS, slots: SLOTS, host: 'pc', pid: 42, nowMs: 1_800_000,
      icons: { aaa: 'C:\\repo\\icons\\head-badge.ico', bbb: '' },
    });
    expect(out.windows.aaa.icon).toBe('C:\\repo\\icons\\head-badge.ico');
    expect(out.windows.bbb.icon).toBe('');
    const bare = buildWindowsFile({ windows: WINDOWS, slots: SLOTS, host: 'pc', pid: 42, nowMs: 1_800_000 });
    expect(bare.windows.aaa.icon).toBe('');
  });

  it('carries focusedAt from the slot, zero when the slot never had focus', () => {
    const out = buildWindowsFile({
      windows: WINDOWS, slots: SLOTS, host: 'pc', pid: 42, nowMs: 1_800_000,
    });
    expect(out.windows.aaa.focusedAt).toBe(1650);
    expect(out.windows.bbb.focusedAt).toBe(0);
  });

  // Отметка «вернули в непросмотренное» едет читателю: у пикера своя отметка
  // взгляда, и откат одного focusedAt её не перебивает.
  it('carries unreadAt from the slot, zero when nobody marked it', () => {
    const out = buildWindowsFile({
      windows: WINDOWS, slots: SLOTS, host: 'pc', pid: 42, nowMs: 1_800_000,
    });
    expect(out.windows.aaa.unreadAt).toBe(1680);
    expect(out.windows.bbb.unreadAt).toBe(0);
  });

  // Читатель различает терминалы в строке поимённо, и узнать их имя ему
  // неоткуда: окон он не видит. Одной пометки «окно есть» не хватает — на этой
  // машине рядом живут Windows Terminal и WezTerm.
  it('names the terminal of each window, and stays empty when it is unknown', () => {
    const out = buildWindowsFile({
      windows: WINDOWS, slots: SLOTS, host: 'pc', pid: 42, nowMs: 1_800_000,
    });
    expect(out.windows.aaa.app).toBe('WindowsTerminal.exe');
    expect(out.windows.bbb.app).toBe('wezterm-gui.exe');
    const older = buildWindowsFile({
      windows: [{ title: 'x', sessionId: 'aaa' }], slots: SLOTS, host: 'pc', pid: 42, nowMs: 0,
    });
    expect(older.windows.aaa.app).toBe('');
  });

  // Свёрнутость окна знает только трекер: у читателя окон нет вовсе, а нужна
  // она ему затем, чтобы гасить строку и не звать её в раскладку. Правило
  // свёрнутости здесь не своё, а то же самое, по которому её пропускает сам
  // тик (`isMinimized` в tracker-helpers): вторая копия разошлась бы с первой
  // молча — трекер продолжал бы игнорировать окно при расстановке, а список у
  // читателя показывал бы его обычным.
  it('publishes whether the window is minimized, by the tracker rule', () => {
    const windows = [
      { title: 'hidden', sessionId: 'aaa', bounds: { x: -32000, y: -32000, width: 800, height: 600 } },
      { title: 'shown', sessionId: 'bbb', bounds: { x: 100, y: 100, width: 800, height: 600 } },
    ];
    const out = buildWindowsFile({ windows, slots: SLOTS, host: 'pc', pid: 1, nowMs: 0 });
    expect(out.windows.aaa.minimized).toBe(true);
    expect(out.windows.bbb.minimized).toBe(false);
  });

  it('carries host, pid and a generated stamp in seconds', () => {
    const out = buildWindowsFile({
      windows: [], slots: {}, host: 'pc', pid: 42, nowMs: 1_800_500,
    });
    expect(out).toEqual({ host: 'pc', pid: 42, generated: 1800, windows: {}, snapshots: [], projects: [], headZones: {} });
  });

  it('survives a window whose session has no slot yet', () => {
    const out = buildWindowsFile({
      windows: [{ title: 'fresh', sessionId: 'zzz' }], slots: {}, host: 'pc', pid: 1, nowMs: 0,
    });
    expect(out.windows.zzz).toEqual({
      title: 'fresh', desktop: null, lastSeen: 0, focusedAt: 0, unreadAt: 0, app: '', pid: 0, icon: '', minimized: false, background: false,
      monitor: null, zone: null, slot: null,
    });
  });

  // claude-wt session type на pc-virt находит по pid сокет gui-sock-<pid>
  // окна WezTerm. Мусор и отсутствие — ноль, как у прочих чисел записи.
  it('carries the pid of the window process, zero when unknown or junk', () => {
    const out = buildWindowsFile({
      windows: [
        { title: 'a', sessionId: 'aaa', app: 'wezterm-gui.exe', pid: 31544 },
        { title: 'b', sessionId: 'bbb', pid: -3 },
        { title: 'c', sessionId: 'ccc', pid: '17' },
        { title: 'd', sessionId: 'ddd' },
      ],
      slots: {}, host: 'pc', pid: 1, nowMs: 0,
    });
    expect(out.windows.aaa.pid).toBe(31544);
    expect(out.windows.bbb.pid).toBe(0);
    expect(out.windows.ccc.pid).toBe(0);
    expect(out.windows.ddd.pid).toBe(0);
  });

  it('survives missing windows and slots', () => {
    expect(buildWindowsFile({ host: 'pc', pid: 1, nowMs: 0 }).windows).toEqual({});
  });

  // Адрес просьбы едет читателю тем же файлом, что и окна: согласовывать порт
  // руками в двух проектах — ровно то, на чём ломается база топика MQTT.
  it('names the http port when one is configured', () => {
    const out = buildWindowsFile({
      windows: WINDOWS, slots: SLOTS, host: 'pc', pid: 42, nowMs: 1_800_000,
      httpPort: 9722,
    });
    expect(out.http).toEqual({ port: 9722 });
  });

  // Имя машины (`host`) с pc-virt не резолвится (popstas-nb → EAI_AGAIN), и
  // читателю нужен адрес, по которому до слушателя доходят оттуда. Его знает
  // только человек — ключ `httpHost` конфига.
  it('names the http host when one is configured', () => {
    const out = buildWindowsFile({
      windows: WINDOWS, slots: SLOTS, host: 'pc', pid: 42, nowMs: 1_800_000,
      httpPort: 9722, httpHost: ' nb.popstas.pro ',
    });
    expect(out.http).toEqual({ port: 9722, host: 'nb.popstas.pro' });
  });

  it('omits http.host when it is empty or junk', () => {
    for (const httpHost of ['', '  ', 42, null, undefined]) {
      const out = buildWindowsFile({
        windows: WINDOWS, slots: SLOTS, host: 'pc', pid: 42, nowMs: 1_800_000, httpPort: 9722, httpHost,
      });
      expect(out.http).toEqual({ port: 9722 });
    }
  });

  it('a host without a port is still no http at all', () => {
    const out = buildWindowsFile({
      windows: WINDOWS, slots: SLOTS, host: 'pc', pid: 42, nowMs: 1_800_000, httpHost: 'nb.popstas.pro',
    });
    expect('http' in out).toBe(false);
  });

  // Ключа нет вовсе, а не `null` и не ноль: читатель отличает «порта не знаю»
  // от «порт такой» наличием ключа, и это то же правило, по которому пустой
  // `mqttBase` значит «спроси свой конфиг».
  it('omits the http key when no port is configured', () => {
    const out = buildWindowsFile({
      windows: WINDOWS, slots: SLOTS, host: 'pc', pid: 42, nowMs: 1_800_000,
    });
    expect('http' in out).toBe(false);
  });

  // Мусор читается как отсутствие: конфиг правит человек, и строка "9722" или
  // ноль не должны превратиться в адрес, по которому никто не слушает.
  it('treats a junk port as no port at all', () => {
    for (const httpPort of ['9722', 0, -1, null, NaN]) {
      const out = buildWindowsFile({
        windows: WINDOWS, slots: SLOTS, host: 'pc', pid: 42, nowMs: 1_800_000, httpPort,
      });
      expect('http' in out).toBe(false);
    }
  });
});

describe('windowsFingerprint', () => {
  it('ignores the order of sessions', () => {
    const a = { one: { desktop: 1, title: 'x' }, two: { desktop: 2, title: 'y' } };
    const b = { two: { desktop: 2, title: 'y' }, one: { desktop: 1, title: 'x' } };
    expect(windowsFingerprint(a)).toBe(windowsFingerprint(b));
  });

  it('notices a session that moved to another window process', () => {
    const base = { one: { desktop: 1, title: 'x', pid: 10 } };
    expect(windowsFingerprint({ one: { desktop: 1, title: 'x', pid: 11 } })).not.toBe(windowsFingerprint(base));
  });

  it('notices a moved desktop, a renamed window and a closed one', () => {
    const base = { one: { desktop: 1, title: 'x' } };
    expect(windowsFingerprint({ one: { desktop: 2, title: 'x' } })).not.toBe(windowsFingerprint(base));
    expect(windowsFingerprint({ one: { desktop: 1, title: 'y' } })).not.toBe(windowsFingerprint(base));
    expect(windowsFingerprint({})).not.toBe(windowsFingerprint(base));
  });

  // Иначе взгляд на окно доезжал бы до читателя только сердцебиением, раз в
  // тридцать секунд: кружок в чужом списке гас бы через полминуты после того,
  // как на сессию сходили, а возврат в непрочитанное — столько же держался бы
  // погашенным.
  // Новая метка head или правка иконки в настройках не ждут сердцебиения.
  it('notices a changed icon', () => {
    const base = { one: { desktop: 1, title: 'x', icon: '' } };
    expect(windowsFingerprint({ one: { desktop: 1, title: 'x', icon: 'C:\\ico\\head-badge.ico' } }))
      .not.toBe(windowsFingerprint(base));
  });

  it('notices a fresh unread mark', () => {
    const base = { one: { desktop: 1, title: 'x', focusedAt: 100, unreadAt: 0 } };
    expect(windowsFingerprint({ one: { desktop: 1, title: 'x', focusedAt: 100, unreadAt: 150 } }))
      .not.toBe(windowsFingerprint(base));
  });

  it('notices a fresh focus stamp', () => {
    const base = { one: { desktop: 1, title: 'x', focusedAt: 100 } };
    expect(windowsFingerprint({ one: { desktop: 1, title: 'x', focusedAt: 200 } }))
      .not.toBe(windowsFingerprint(base));
  });

  // Без этого свёрнутое окно доезжало бы до читателя только сердцебиением, до
  // тридцати секунд: человек убрал окно в панель задач, а строка в чужом
  // списке ещё полминуты стоит яркой.
  it('notices a window that has just been minimized', () => {
    const base = { one: { desktop: 1, title: 'x', minimized: false } };
    expect(windowsFingerprint({ one: { desktop: 1, title: 'x', minimized: true } }))
      .not.toBe(windowsFingerprint(base));
  });

  it('does not confuse two layouts whose titles differ only by a space', () => {
    const a = { one: { desktop: 1, title: 'a b' }, two: { desktop: 1, title: 'c' } };
    const b = { one: { desktop: 1, title: 'a' }, two: { desktop: 1, title: 'b c' } };
    expect(windowsFingerprint(a)).not.toBe(windowsFingerprint(b));
  });
});

describe('shouldWriteWindowsFile', () => {
  const args = { fingerprint: 'x', lastFingerprint: 'x', lastWriteMs: 1000, nowMs: 2000 };

  it('writes the very first time', () => {
    expect(shouldWriteWindowsFile({ ...args, lastWriteMs: 0 })).toBe(true);
  });

  it('writes when the layout changed', () => {
    expect(shouldWriteWindowsFile({ ...args, fingerprint: 'y' })).toBe(true);
  });

  it('stays quiet while nothing changed', () => {
    expect(shouldWriteWindowsFile(args)).toBe(false);
  });

  it('writes anyway once the heartbeat is due', () => {
    const nowMs = 1000 + WINDOWS_FILE_HEARTBEAT_MS;
    expect(shouldWriteWindowsFile({ ...args, nowMs })).toBe(true);
    expect(shouldWriteWindowsFile({ ...args, nowMs: nowMs - 1 })).toBe(false);
  });

  // Вернувшийся за комп не ждёт сердцебиения: отметка ввода обогнала
  // опубликованную на период сердцебиения - пишем сразу.
  describe('lastInputAt ahead of the published one', () => {
    const hb = WINDOWS_FILE_HEARTBEAT_MS / 1000;
    const input = { ...args, lastInputAtPublished: 5000 };

    it('writes at the heartbeat gap', () => {
      expect(shouldWriteWindowsFile({ ...input, lastInputAt: 5000 + hb })).toBe(true);
    });

    it('stays quiet one second short of it', () => {
      expect(shouldWriteWindowsFile({ ...input, lastInputAt: 5000 + hb - 1 })).toBe(false);
    });

    it('stays quiet when either mark is missing', () => {
      expect(shouldWriteWindowsFile({ ...input, lastInputAt: null })).toBe(false);
      expect(shouldWriteWindowsFile({ ...input, lastInputAt: 9000, lastInputAtPublished: null })).toBe(false);
      expect(shouldWriteWindowsFile({ ...input, lastInputAt: undefined })).toBe(false);
    });
  });
});

const SNAPSHOTS = [{
  id: 'snap-1',
  created: 1_700_000,
  sessions: [
    { id: 'aaa', title: 'ccfzf-picker', cwd: '/home/user/projects/js/ccfzf-picker',
      bounds: { x: 0, y: 0, width: 800, height: 600 }, desktop: 2, monitor: 0 },
    { id: 'ccc', title: 'gone', cwd: '/home/user/projects/js/notes',
      bounds: { x: 10, y: 10, width: 400, height: 300 }, desktop: 1, monitor: 1 },
  ],
}];

describe('buildWindowsFile — снимки', () => {
  it('кладёт снимки обрезанными: без bounds, desktop и monitor', () => {
    // Геометрия нужна только восстановлению, а оно живёт на этой же машине и
    // читает свой файл. Читателю она ехала бы в каждом тике --state, раз в
    // секунду.
    const out = buildWindowsFile({
      windows: WINDOWS, slots: SLOTS, host: 'pc', pid: 42,
      nowMs: 1_800_000, snapshots: SNAPSHOTS,
    });
    expect(out.snapshots).toEqual([{
      id: 'snap-1',
      created: 1_700_000,
      sessions: [
        { id: 'aaa', title: 'ccfzf-picker', cwd: '/home/user/projects/js/ccfzf-picker' },
        { id: 'ccc', title: 'gone', cwd: '/home/user/projects/js/notes' },
      ],
    }]);
  });
});

describe('windowsFingerprint — снимки', () => {
  it('новый снимок меняет отпечаток', () => {
    // Иначе снимок доезжал бы до читателя только сердцебиением — до тридцати
    // секунд. Снимки редкие (debounce 60 с), лишних записей это не даёт.
    const windows = buildWindowsFile({
      windows: WINDOWS, slots: SLOTS, host: 'pc', pid: 42, nowMs: 1_800_000,
    }).windows;
    const before = windowsFingerprint(windows, []);
    const after = windowsFingerprint(windows, [{ id: 'snap-1', created: 1_700_000 }]);
    expect(after).not.toBe(before);
  });

  it('отпечаток без снимков совпадает с прежним', () => {
    // Второй аргумент необязателен: вызовов windowsFingerprint(windows) в
    // тестах и коде хватает, и все они должны остаться верными.
    const windows = buildWindowsFile({
      windows: WINDOWS, slots: SLOTS, host: 'pc', pid: 42, nowMs: 1_800_000,
    }).windows;
    expect(windowsFingerprint(windows, [])).toBe(windowsFingerprint(windows));
  });
});

describe('buildWindowsFile — projects', () => {
  // Хоткеи едут читателю на другую машину: единственный их источник — конфиг
  // здесь, а регистрирует клавиши ccfzf-picker там. Записи без хоткея едут
  // тоже, без ключа hotkey: по ним агрегатор находит проект-владельца сессии
  // из подкаталога, и тип из ^K ложится на эту запись, а не новой рядом.
  it('publishes every project, the hotkey only where there is one', () => {
    const out = buildWindowsFile({
      windows: [], slots: {}, host: 'pc', pid: 42, nowMs: 0,
      projects: [
        { name: 'home', cwd: '/p/home', hotkey: 'Ctrl+F11', profile: 'home' },
        { name: 'plain', cwd: '/p/plain', profile: 'work' },
      ],
    });
    expect(out.projects).toEqual([
      { cwd: '/p/home', name: 'home', hotkey: 'Ctrl+F11' },
      { cwd: '/p/plain', name: 'plain' },
    ]);
  });

  // profile — знание про Windows Terminal на этой машине; читателю оно
  // бесполезно, а лишнее поле в чужом файле рано или поздно кто-нибудь прочтёт.
  it('does not leak the terminal profile to the reader', () => {
    const out = buildWindowsFile({
      windows: [], slots: {}, host: 'pc', pid: 42, nowMs: 0,
      projects: [{ name: 'home', cwd: '/p/home', hotkey: 'Ctrl+F11', profile: 'home' }],
    });
    expect(out.projects[0].profile).toBeUndefined();
  });

  // Правила значков — знание этой машины (пути .ico на ней же), читателю
  // файла трекера они ни к чему.
  it('правила значков badges в файл трекера не едут', () => {
    const out = buildWindowsFile({
      windows: [], slots: {}, host: 'pc', pid: 42, nowMs: 0,
      projects: [{ name: 'exp', cwd: '/p/exp', badges: [{ match: '-tg-', icon: 'C:\\ico\\tg.ico' }] }],
    });
    expect(out.projects[0]).not.toHaveProperty('badges');
  });

  // Ключ на месте всегда — читателю дешевле пустой массив, чем проверка на
  // отсутствие ключа при каждом использовании. То же правило, что у snapshots.
  it('запись без cwd не едет', () => {
    const out = buildWindowsFile({ windows: [], slots: {}, host: 'pc', pid: 1, nowMs: 0,
      projects: [{ name: 'x' }, { name: 'y', cwd: '' }, null] });
    expect(out.projects).toEqual([]);
  });

  it('keeps the key even with nothing to publish', () => {
    expect(buildWindowsFile({ host: 'pc', pid: 1, nowMs: 0 }).projects).toEqual([]);
  });
});

describe('buildWindowsFile — иконки проектов', () => {
  // Строкам без окна (история и проекты пикера) иконку брать больше неоткуда:
  // в записи окна она есть только у открытого.
  it('едет полем icon, проект без хоткея — без ключа hotkey', () => {
    const out = buildWindowsFile({
      windows: [], slots: {}, host: 'pc', pid: 42, nowMs: 0,
      projects: [
        { name: 'home', cwd: '/p/home', hotkey: 'Ctrl+F11' },
        { name: 'plain', cwd: '/p/plain' },
        { name: 'none', cwd: '/p/none' },
      ],
      projectIcons: { '/p/home': 'C:\\ico\\home.ico', '/p/plain': 'C:\\ico\\plain.ico' },
    });
    expect(out.projects).toEqual([
      { cwd: '/p/home', name: 'home', hotkey: 'Ctrl+F11', icon: 'C:\\ico\\home.ico' },
      // Без ключа hotkey, а не с пустым: агрегатор прежней версии выбрасывает
      // запись без хоткея — то есть новое поле старому читателю ничего не ломает.
      { cwd: '/p/plain', name: 'plain', icon: 'C:\\ico\\plain.ico' },
      { cwd: '/p/none', name: 'none' },
    ]);
  });

  it('значок head — верхним полем headIcon, и только когда он есть', () => {
    const base = { windows: [], slots: {}, host: 'pc', pid: 1, nowMs: 0 };
    expect(buildWindowsFile({ ...base, headIcon: 'C:\\repo\\icons\\head-badge.ico' }).headIcon)
      .toBe('C:\\repo\\icons\\head-badge.ico');
    expect('headIcon' in buildWindowsFile(base)).toBe(false);
  });
});

describe('windowsFingerprint — иконки проектов', () => {
  // Правка иконки в настройках не должна ждать сердцебиения.
  it('замечает сменённую иконку проекта и значок head', () => {
    const win = { one: { desktop: 1, title: 'x', focusedAt: 0 } };
    const a = [{ cwd: '/p/home', name: 'home', icon: 'C:\\a.ico' }];
    const b = [{ cwd: '/p/home', name: 'home', icon: 'C:\\b.ico' }];
    expect(windowsFingerprint(win, [], a)).not.toBe(windowsFingerprint(win, [], b));
    expect(windowsFingerprint(win, [], a, 'C:\\head-badge.ico')).not.toBe(windowsFingerprint(win, [], a, 'C:\\other-badge.ico'));
  });
});

describe('windowsFingerprint — projects', () => {
  // Без этого смена хоткея в конфиге доезжала бы до читателя только
  // сердцебиением — до тридцати секунд, — а если расклад окон при этом не
  // менялся, то и вовсе ждала бы чужого движения.
  it('notices a changed hotkey', () => {
    const win = { one: { desktop: 1, title: 'x', focusedAt: 0 } };
    const a = [{ cwd: '/p/home', name: 'home', hotkey: 'Ctrl+F11' }];
    const b = [{ cwd: '/p/home', name: 'home', hotkey: 'Ctrl+F12' }];
    expect(windowsFingerprint(win, [], a)).not.toBe(windowsFingerprint(win, [], b));
  });

  it('notices a project that gained or lost its hotkey', () => {
    const win = { one: { desktop: 1, title: 'x', focusedAt: 0 } };
    const one = [{ cwd: '/p/home', name: 'home', hotkey: 'Ctrl+F11' }];
    expect(windowsFingerprint(win, [], [])).not.toBe(windowsFingerprint(win, [], one));
  });
});

describe('buildWindowsFile — тип проекта', () => {
  it('едет полем type, у проекта без типа ключа нет', () => {
    const out = buildWindowsFile({
      windows: [], slots: {}, host: 'pc', pid: 42, nowMs: 0,
      projects: [
        { name: 'home', cwd: '/p/home', hotkey: 'Ctrl+F11', type: 'home' },
        { name: 'site', cwd: '/p/site', type: 'work' },
        { name: 'none', cwd: '/p/none' },
      ],
    });
    expect(out.projects).toEqual([
      { cwd: '/p/home', name: 'home', hotkey: 'Ctrl+F11', type: 'home' },
      { cwd: '/p/site', name: 'site', type: 'work' },
      { cwd: '/p/none', name: 'none' },
    ]);
  });

  it('тип нормализуется и здесь: запись из обхода normalizeProjects не везёт мусор', () => {
    const out = buildWindowsFile({
      windows: [], slots: {}, host: 'pc', pid: 42, nowMs: 0,
      projects: [{ name: 'a', cwd: '/p/a', type: ' Work ' }, { name: 'b', cwd: '/p/b', type: '  ' }],
    });
    expect(out.projects).toEqual([{ cwd: '/p/a', name: 'a', type: 'work' }, { cwd: '/p/b', name: 'b' }]);
  });
});

describe('windowsFingerprint — тип проекта', () => {
  // Смена типа из ^K пикера видна читателю только по файлу трекера — ждать
  // сердцебиения (до 30 с) ответ на просьбу не должен.
  it('замечает сменённый, появившийся и снятый тип', () => {
    const win = { one: { desktop: 1, title: 'x', focusedAt: 0 } };
    const work = [{ cwd: '/p/a', name: 'a', type: 'work' }];
    const home = [{ cwd: '/p/a', name: 'a', type: 'home' }];
    const bare = [{ cwd: '/p/a', name: 'a', hotkey: 'Ctrl+F11' }];
    const typed = [{ cwd: '/p/a', name: 'a', hotkey: 'Ctrl+F11', type: 'work' }];
    expect(windowsFingerprint(win, [], work)).not.toBe(windowsFingerprint(win, [], home));
    expect(windowsFingerprint(win, [], bare)).not.toBe(windowsFingerprint(win, [], typed));
  });
});

const payload = (windows, projects = []) => ({ windows, projects });

describe('signalPrint', () => {
  it('does not notice a fresh focus stamp', () => {
    // focusedAt меняется на каждый alt-tab. Войди он сюда — пикер ходил бы по
    // ssh десятки раз в минуту, то есть ровно то, от чего уходим.
    const a = payload({ s1: { focusedAt: 1, lastSeen: 10, title: 'a', app: 'wt', minimized: false } });
    const b = payload({ s1: { focusedAt: 999, lastSeen: 99, title: 'b', app: 'kitty', minimized: false } });
    expect(signalPrint(a)).toBe(signalPrint(b));
  });

  it('notices a new binding', () => {
    const a = payload({ s1: { minimized: false } });
    const b = payload({ s1: { minimized: false }, s2: { minimized: false } });
    expect(signalPrint(a)).not.toBe(signalPrint(b));
  });

  it('notices a closed window', () => {
    const a = payload({ s1: { minimized: false }, s2: { minimized: false } });
    const b = payload({ s1: { minimized: false } });
    expect(signalPrint(a)).not.toBe(signalPrint(b));
  });

  it('notices a minimized window', () => {
    // Свёрнутое уходит из плитки, и снимок пикера обязан это знать.
    const a = payload({ s1: { minimized: false } });
    const b = payload({ s1: { minimized: true } });
    expect(signalPrint(a)).not.toBe(signalPrint(b));
  });

  it('notices a changed project hotkey', () => {
    const a = payload({}, [{ cwd: '/p', hotkey: 'Ctrl+F1' }]);
    const b = payload({}, [{ cwd: '/p', hotkey: 'Ctrl+F2' }]);
    expect(signalPrint(a)).not.toBe(signalPrint(b));
  });

  it('ignores the order of keys', () => {
    const a = payload({ s1: { minimized: false }, s2: { minimized: false } });
    const b = payload({ s2: { minimized: false }, s1: { minimized: false } });
    expect(signalPrint(a)).toBe(signalPrint(b));
  });
});

describe('shouldWriteSignal', () => {
  it('writes the very first time', () => {
    expect(shouldWriteSignal({ print: 'a', lastPrint: null })).toBe(true);
  });

  it('writes when the fingerprint changed', () => {
    expect(shouldWriteSignal({ print: 'b', lastPrint: 'a' })).toBe(true);
  });

  it('has no heartbeat', () => {
    // У файла окон оно есть и там оправдано — читатель на другой машине должен
    // видеть, что трекер жив. Здесь наоборот: сердцебиение будило бы скрытый
    // пикер каждые полминуты впустую.
    expect(shouldWriteSignal({ print: 'a', lastPrint: 'a' })).toBe(false);
  });
});

describe('signalPath', () => {
  const saved = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE };
  const restore = () => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  };

  it('lives in the picker config directory', () => {
    expect(signalPath()).toBe(
      path.join(os.homedir(), '.config', 'ccfzf-picker', 'tracker-signal.json'),
    );
  });

  // Дом считается тем же порядком, что и у читателя (`home_dir` в main.rs
  // пикера): сперва HOME, потом USERPROFILE. `os.homedir()` на Windows на
  // HOME не смотрит вовсе — писали бы мы в один каталог, а пикер читал бы из
  // другого, и отказ был бы молчаливым: сигнал не приходит никогда, и от
  // «трекер не выкачен» это неотличимо.
  it('prefers HOME over USERPROFILE, the way the picker reads it', () => {
    try {
      process.env.HOME = path.join('C:', 'msys', 'home', 'user');
      process.env.USERPROFILE = path.join('C:', 'Users', 'user');
      expect(signalPath()).toBe(
        path.join('C:', 'msys', 'home', 'user', '.config', 'ccfzf-picker', 'tracker-signal.json'),
      );
    } finally {
      restore();
    }
  });

  it('falls back to USERPROFILE when HOME is unset', () => {
    try {
      delete process.env.HOME;
      process.env.USERPROFILE = path.join('C:', 'Users', 'user');
      expect(signalPath()).toBe(
        path.join('C:', 'Users', 'user', '.config', 'ccfzf-picker', 'tracker-signal.json'),
      );
    } finally {
      restore();
    }
  });
});

// Где стоит сессия: монитор, основная зона и место. Читают это head на
// pc-virt (session-find) и пикер — окон у них нет, а знать, куда класть
// следующего ребёнка и где стоит группа, нужно. Числа — с popstas-nb.
describe('buildWindowsFile — зоны head', () => {
  const LAYOUT = {
    monitors: [
      { monitor: 1, rect: { x: 0, y: 0, width: 1722, height: 1200 } },
      { monitor: 3, rect: { x: 1920, y: 0, width: 1920, height: 1160 } },
    ],
    zones: [
      { monitor: 1, position: 3, rect: { x: -8, y: 0, width: 916, height: 1208 } },
      { monitor: 1, position: 4, rect: { x: 892, y: 0, width: 838, height: 1208 } },
    ],
  };
  const HEAD = { id: 21, title: 'head', sessionId: 'h', app: 'WindowsTerminal.exe', bounds: { x: -8, y: 0, width: 916, height: 1208 } };
  const build = (windows, extra = {}) => buildWindowsFile({
    windows, slots: {}, host: 'nb', pid: 1, nowMs: 1_800_000, ...extra,
  });

  it('у окна в зоне есть monitor, zone и slot', () => {
    const child = { id: 22, title: 'c', sessionId: 'c', bounds: { x: 892, y: 604, width: 838, height: 604 } };
    const out = build([HEAD, child], { layout: LAYOUT, headZones: { 1: [3, 4] } });
    expect(out.windows.h).toMatchObject({ monitor: 1, zone: 3, slot: 1 });
    expect(out.windows.c).toMatchObject({ monitor: 1, zone: 4, slot: 2 });
  });

  it('окно вне зон, но на мониторе — monitor есть, zone и slot null', () => {
    const w = { id: 23, title: 'r', sessionId: 'r', bounds: { x: 2000, y: 100, width: 600, height: 400 } };
    expect(build([w], { layout: LAYOUT }).windows.r).toMatchObject({ monitor: 3, zone: null, slot: null });
  });

  it('свёрнутое окно — три null', () => {
    const w = { id: 24, title: 'm', sessionId: 'm', bounds: { x: -32000, y: -32000, width: 160, height: 28 } };
    expect(build([w], { layout: LAYOUT }).windows.m).toMatchObject({ minimized: true, monitor: null, zone: null, slot: null });
  });

  it('без layout — три null, headZones: {}', () => {
    const out = build([HEAD]);
    expect(out.windows.h).toMatchObject({ monitor: null, zone: null, slot: null });
    expect(out.headZones).toEqual({});
  });

  it('headZones — копия нормализованного конфига', () => {
    expect(build([HEAD], { layout: LAYOUT, headZones: { 1: [3, 4] } }).headZones).toEqual({ 1: [3, 4] });
  });

  it('отпечаток меняется, когда окно переехало в другую зону', () => {
    const a = build([HEAD], { layout: LAYOUT });
    const b = build([{ ...HEAD, bounds: { x: 892, y: 0, width: 838, height: 1208 } }], { layout: LAYOUT });
    expect(windowsFingerprint(a.windows)).not.toBe(windowsFingerprint(b.windows));
  });

  it('отпечаток меняется на смену места внутри зоны', () => {
    const a = build([{ ...HEAD, bounds: { x: 892, y: 0, width: 838, height: 604 } }], { layout: LAYOUT });
    const b = build([{ ...HEAD, bounds: { x: 892, y: 604, width: 838, height: 604 } }], { layout: LAYOUT });
    expect(windowsFingerprint(a.windows)).not.toBe(windowsFingerprint(b.windows));
  });

  // Сигнал будит скрытый пикер ради хоткеев и состава. Зона его не касается
  // намеренно: иначе каждое перетаскивание окна гоняло бы пикер по ssh.
  it('signalPrint от зоны не зависит', () => {
    const a = build([HEAD], { layout: LAYOUT });
    const b = build([{ ...HEAD, bounds: { x: 892, y: 0, width: 838, height: 1208 } }], { layout: LAYOUT });
    expect(signalPrint(a)).toBe(signalPrint(b));
  });
});

describe('lastInputAt', () => {
  const base = { windows: WINDOWS, slots: SLOTS, host: 'pc', pid: 42, nowMs: 1_800_000 };

  it('целое > 0 едет в файл как есть', () => {
    expect(buildWindowsFile({ ...base, lastInputAt: 1797113000 }).lastInputAt).toBe(1797113000);
  });

  // Нет данных - ключа нет: читатель (ccfzf) отличает «не знаю» от «давно не трогал».
  it.each([null, 0, -1, 1.5, 'x', undefined, NaN])('%j - ключа нет', (v) => {
    expect('lastInputAt' in buildWindowsFile({ ...base, lastInputAt: v })).toBe(false);
  });

  it('отпечатки от lastInputAt не зависят', () => {
    const a = buildWindowsFile({ ...base, lastInputAt: 1797113000 });
    const b = buildWindowsFile({ ...base, lastInputAt: 1797113999 });
    expect(windowsFingerprint(a.windows, a.snapshots, a.projects)).toBe(windowsFingerprint(b.windows, b.snapshots, b.projects));
    expect(signalPrint(a)).toBe(signalPrint(b));
  });
});

describe('localWindowsFileName', () => {
  it('имя по машине, чужие знаки — подчёркивание', () => {
    expect(localWindowsFileName('popstas-nb')).toBe('popstas-nb.json');
    expect(localWindowsFileName('my host/1')).toBe('my_host_1.json');
    expect(localWindowsFileName('')).toBe('unknown.json');
  });
});

describe('buildWindowsFile: скрытая сессия', () => {
  it('без слота попадает в файл; свёрнутой не называется только с отметкой background', () => {
    const min = (id, sessionId) => ({ id, sessionId, title: sessionId, bounds: { x: -32000, y: -32000, width: 800, height: 600 } });
    const file = buildWindowsFile({
      windows: [min(1, 'hidden'), min(2, 'plain')], slots: {}, host: 'nb', pid: 1, nowMs: 0,
      background: new Set(['hidden']),
    });
    expect(file.windows.hidden).toMatchObject({ minimized: false, desktop: null, monitor: null });
    expect(file.windows.plain.minimized).toBe(true);
    expect(file.windows.hidden.background).toBe(true);
    expect(file.windows.plain.background).toBe(false);
  });

  it('поднятое из фона окно с отметкой в фоне не называется, смена видна отпечатку', () => {
    const build = x => buildWindowsFile({
      windows: [{ id: 1, sessionId: 'hidden', title: 'hidden', bounds: { x, y: 0, width: 800, height: 600 } }],
      slots: {}, host: 'nb', pid: 1, nowMs: 0, background: new Set(['hidden']),
    }).windows;
    const raised = build(0);
    expect(raised.hidden.background).toBe(false);
    // `minimized` у скрытой сессии не меняется, поэтому без поля в отпечатке
    // смена ждала бы сердцебиения.
    expect(windowsFingerprint(build(-32000))).not.toBe(windowsFingerprint(raised));
  });
});

describe('отложенные сессии (snoozed)', () => {
  const build = extra => buildWindowsFile({ windows: [], slots: {}, host: 'nb', pid: 1, nowMs: 0, ...extra });
  const print = snoozed => windowsFingerprint({ one: { desktop: 1, title: 'x' } }, [], [], '', snoozed);

  it('кладёт id и срок на верхний уровень файла', () => {
    expect(build({ snoozed: { s1: 1_700_000_100 } }).snoozed).toEqual({ s1: 1_700_000_100 });
  });

  it('без отложенных ключа нет', () => {
    expect(build({})).not.toHaveProperty('snoozed');
    expect(build({ snoozed: {} })).not.toHaveProperty('snoozed');
  });

  it('новый, снятый или переложенный id меняет отпечаток', () => {
    const base = print({ s1: 100 });
    expect(print({})).not.toBe(base);
    expect(print({ s1: 100, s2: 200 })).not.toBe(base);
    expect(print({ s2: 100 })).not.toBe(base);
    expect(print({ s1: 300 })).not.toBe(base);
  });

  it('порядок ключей отпечаток не меняет', () => {
    expect(print({ a: 1, b: 2 })).toBe(print({ b: 2, a: 1 }));
  });

  it('пустой набор оставляет прежний отпечаток', () => {
    expect(print({})).toBe(windowsFingerprint({ one: { desktop: 1, title: 'x' } }, [], [], ''));
  });

  it('signalPrint от отложенных не зависит', () => {
    expect(signalPrint(build({ snoozed: { s1: 100 } }))).toBe(signalPrint(build({})));
  });
});
