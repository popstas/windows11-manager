import { describe, it, expect } from 'vitest';
import {
  CLAUDE_WT_DEFAULTS,
  mergeClaudeWtConfig,
  TERMINAL_EXECUTABLES,
  isTerminalPath,
  terminalAppName,
  desktopOnlyActions,
  layoutFingerprint,
  focusedSessionIds,
  unresolvedTitles,
  indexWanted,
  emptyTickStats,
  recordTick,
  claudeWtHealth,
  isStaleTick,
  FOCUS_SUPPRESS_MS,
  sameTitleSessionIds,
  unreadFocusedAt,
  suppressFocus,
  applyFocusSuppression,
  applyPendingUnread,
  sessionMark,
  desktopRelearnTarget,
  desktopFollowTarget,
  relearnedDesktop,
  FOLLOW_GRACE_MS,
} from './daemon-helpers.js';
import { TERMINAL_DEFAULTS, isLegacyLaunch } from './terminal-helpers.js';

describe('mergeClaudeWtConfig', () => {
  it('dockCommands: умолчание пусто, мусор отбрасывается', () => {
    expect(mergeClaudeWtConfig({}).dockCommands).toEqual([]);
    expect(mergeClaudeWtConfig({ dockCommands: 'x' }).dockCommands).toEqual([]);
    expect(mergeClaudeWtConfig({
      dockCommands: [{ label: 'brs', text: '/brainstorming' }, { label: '', text: '/x' }, null],
    }).dockCommands).toEqual([{ label: 'brs', text: '/brainstorming' }]);
  });

  it('dockDictation: умолчание ctrl+space, строка обрезается, не строка — умолчание', () => {
    expect(mergeClaudeWtConfig({}).dockDictation).toBe('ctrl+space');
    expect(mergeClaudeWtConfig({ dockDictation: ' win+h ' }).dockDictation).toBe('win+h');
    expect(mergeClaudeWtConfig({ dockDictation: '' }).dockDictation).toBe('');
    expect(mergeClaudeWtConfig({ dockDictation: 5 }).dockDictation).toBe('ctrl+space');
  });

  it('returns the defaults for a missing block', () => {
    // terminals и terminalExecutables в CLAUDE_WT_DEFAULTS пусты намеренно
    // (умолчания живут в terminal-helpers.js и в TERMINAL_EXECUTABLES
    // соответственно), а слияние всегда разворачивает их до полного списка —
    // поэтому сверяем не с самим CLAUDE_WT_DEFAULTS, а с ним же плюс реестры.
    const expected = {
      ...CLAUDE_WT_DEFAULTS,
      terminals: TERMINAL_DEFAULTS,
      terminalExecutables: TERMINAL_EXECUTABLES,
      headZonesProblems: [],
      defaultZones: [],
      defaultZonesProblems: [],
    };
    expect(mergeClaudeWtConfig(undefined)).toEqual(expected);
    expect(mergeClaudeWtConfig(null)).toEqual(expected);
  });

  it('нормализует childCwdRoot, умолчание пусто', () => {
    expect(mergeClaudeWtConfig({}).childCwdRoot).toBe('');
    expect(mergeClaudeWtConfig({ childCwdRoot: '/home/popstas/projects/' }).childCwdRoot).toBe('/home/popstas/projects');
    expect(mergeClaudeWtConfig({ childCwdRoot: 'projects' }).childCwdRoot).toBe('');
  });

  it('кладёт нормализованные headZones и умолчание stack', () => {
    const cfg = mergeClaudeWtConfig({ headZones: { 1: [3, 4], 9: 'x' } });
    expect(cfg.headZones).toEqual({ 1: [3, 4] });
    expect(cfg.headZonesProblems).toHaveLength(1);
    expect(cfg.childPlacement).toBe('stack');
    expect(mergeClaudeWtConfig({ childPlacement: 'free' }).childPlacement).toBe('free');
  });

  it('пауза перед фокусом настраивается, умолчание — не ждать', () => {
    expect(mergeClaudeWtConfig(undefined).focusSettleMs).toBe(0);
    expect(mergeClaudeWtConfig({ focusSettleMs: 1500 }).focusSettleMs).toBe(1500);
    // Ноль — законное значение «не ждать вовсе», а не «не задано».
    expect(mergeClaudeWtConfig({ focusSettleMs: 0 }).focusSettleMs).toBe(0);
  });

  it('overrides only the keys that were given', () => {
    const cfg = mergeClaudeWtConfig({ interval: 2000 });
    expect(cfg.interval).toBe(2000);
    expect(cfg.stableTicks).toBe(CLAUDE_WT_DEFAULTS.stableTicks);
  });

  it('normalizes configured projects', () => {
    const cfg = mergeClaudeWtConfig({
      projects: [
        { name: 'home', cwd: '/p/home', hotkey: ' Ctrl+F11 ', profile: ' home ' },
        { name: 'missing-cwd' },
      ],
    });
    expect(cfg.projects).toEqual([
      { name: 'home', cwd: '/p/home', hotkey: 'Ctrl+F11', profile: 'home' },
    ]);
  });

  // Шаблон окна сессии для head-session (`POST /claude-wt/session-new`).
  // Пустой по умолчанию: без него маршрут отвечает 500, а не открывает голый
  // терминал.
  it('launchSession: empty by default, given args are kept', () => {
    expect(mergeClaudeWtConfig(undefined).launchSession).toEqual({ args: [] });
    expect(mergeClaudeWtConfig({ launchSession: { args: ['ssh', 'x'] } }).launchSession).toEqual({ args: ['ssh', 'x'] });
  });

  it('merges the nested launch and restore blocks instead of replacing them', () => {
    // Задать один windowTimeoutMs, не продублировав auto, должно быть можно.
    const cfg = mergeClaudeWtConfig({
      launch: { args: ['-w', '-1'] },
      restore: { windowTimeoutMs: 5000 },
    });
    // command в умолчаниях launch больше нет: терминал по умолчанию задаёт
    // реестр (terminal → TERMINAL_DEFAULTS), а появившийся здесь command
    // как раз и должен помечать конфиг старым (isLegacyLaunch).
    expect(cfg.launch).toEqual({ args: ['-w', '-1'] });
    expect(cfg.restore).toEqual({
      auto: false, windowTimeoutMs: 5000, launchDelayMs: 2000, settleMs: 500,
    });
  });

  it('merges launchNew the same way as launch', () => {
    const cfg = mergeClaudeWtConfig({
      launchNew: { args: ['ssh', '-t', "cd '{cwd}' && claude -n '{name}'"] },
    });
    expect(cfg.launchNew).toEqual({
      args: ['ssh', '-t', "cd '{cwd}' && claude -n '{name}'"],
    });
  });

  it('does not leak edits back into the defaults', () => {
    mergeClaudeWtConfig({}).launch.args.push('mutated');
    mergeClaudeWtConfig({}).launchNew.args.push('mutated');
    mergeClaudeWtConfig({}).projects.push({ name: 'mutated', cwd: '/mutated' });
    expect(CLAUDE_WT_DEFAULTS.launch.args).toEqual([]);
    expect(CLAUDE_WT_DEFAULTS.launchNew.args).toEqual([]);
    expect(CLAUDE_WT_DEFAULTS.projects).toEqual([]);
  });
});

describe('terminalExecutables в mergeClaudeWtConfig', () => {
  it('мусор в списке отбрасывается поэлементно, годные имена выживают', () => {
    // Ровно та брешь, из-за которой одна опечатка в конфиге гасила узнавание
    // обоих встроенных терминалов: проверка была по length списка целиком,
    // а не по каждому элементу.
    const cfg = mergeClaudeWtConfig({ terminalExecutables: [null, 'alacritty.exe', 123, {}, '  '] });
    expect(cfg.terminalExecutables).toEqual(['alacritty.exe']);
  });

  it('список из одного мусора откатывается на встроенный', () => {
    const cfg = mergeClaudeWtConfig({ terminalExecutables: [null, 123, {}] });
    expect(cfg.terminalExecutables).toEqual(TERMINAL_EXECUTABLES);
  });

  it('обрезает пробелы вокруг годного имени', () => {
    const cfg = mergeClaudeWtConfig({ terminalExecutables: [' alacritty.exe '] });
    expect(cfg.terminalExecutables).toEqual(['alacritty.exe']);
  });
});

describe('умолчания реестра терминалов', () => {
  it('пустой конфиг даёт оба встроенных терминала и дефолт wt', () => {
    const cfg = mergeClaudeWtConfig({});
    expect(cfg.terminal).toBe('wt');
    expect(Object.keys(cfg.terminals).sort()).toEqual(['wezterm', 'wt']);
  });

  // Сторож круга правок: isLegacyLaunch проверяется не на чистом объекте, а
  // на результате настоящего слияния — именно оно и было мёртвой веткой,
  // пока CLAUDE_WT_DEFAULTS.launch нёс command: 'wt.exe' по умолчанию.
  it('конфиг новой формы после слияния не считается старым', () => {
    const cfg = mergeClaudeWtConfig({
      terminal: 'wezterm',
      terminals: { wezterm: { command: 'wezterm-gui.exe', args: ['start', '--'] } },
      launch: { args: ['ssh', '-t', 'ccfzf --session {id} --kiosk'] },
    });
    expect(isLegacyLaunch(cfg)).toBe(false);
  });

  it('конфиг, назвавший launch.command явно, после слияния считается старым', () => {
    const cfg = mergeClaudeWtConfig({
      launch: { command: 'wt.exe', args: ['-w', '-1', 'ssh', '-t', 'ccfzf --session {id} --kiosk'] },
    });
    expect(isLegacyLaunch(cfg)).toBe(true);
  });
});

describe('terminalAppName', () => {
  // Имя уезжает читателю в файле окон: пикер по нему различает терминалы в
  // строке поимённо, а путь установки этой машины ему бесполезен.
  it('оставляет имя файла и выбрасывает каталог, хоть с / хоть с \\', () => {
    expect(terminalAppName('C:\\Program Files\\WezTerm\\wezterm-gui.exe')).toBe('wezterm-gui.exe');
    expect(terminalAppName('c:/x/WindowsTerminal.exe')).toBe('WindowsTerminal.exe');
  });

  it('пустой путь стоит пустой строки, а не падения', () => {
    expect(terminalAppName('')).toBe('');
    expect(terminalAppName(undefined)).toBe('');
  });
});

describe('isTerminalPath', () => {
  it('matches Windows Terminal', () => {
    expect(isTerminalPath('C:\\Program Files\\WindowsApps\\wt\\WindowsTerminal.exe')).toBe(true);
    expect(isTerminalPath('c:/x/windowsterminal.exe')).toBe(true);
  });

  it('rejects anything else', () => {
    expect(isTerminalPath('C:\\Windows\\explorer.exe')).toBe(false);
    expect(isTerminalPath('C:\\x\\WindowsTerminalHelper.exe')).toBe(false);
    expect(isTerminalPath('')).toBe(false);
    expect(isTerminalPath(undefined)).toBe(false);
  });

  it('окно WezTerm — тоже терминал', () => {
    expect(isTerminalPath('C:\\Program Files\\WezTerm\\wezterm-gui.exe')).toBe(true);
  });

  it('список исполняемых можно переопределить конфигом', () => {
    expect(isTerminalPath('C:\\x\\alacritty.exe', ['alacritty.exe'])).toBe(true);
    expect(isTerminalPath('C:\\x\\WindowsTerminal.exe', ['alacritty.exe'])).toBe(false);
  });

  it('почти совпавшее имя терминалом не считается', () => {
    expect(isTerminalPath('C:\\x\\wezterm-gui-helper.exe')).toBe(false);
  });

  it('регистр имени и смешанные разделители пути роли не играют', () => {
    expect(isTerminalPath('c:/Program Files\\WezTerm/WEZTERM-GUI.EXE')).toBe(true);
  });
});

describe('desktopOnlyActions', () => {
  const slots = { a1: { desktop: 2 }, b2: { desktop: null } };
  const tracked = (over = {}) => ({ id: 1, sessionId: 'a1', stableTitle: 'ccfzf', ...over });
  // Окно, вышедшее из сессии: заголовок устоялся на приглашении шелла.
  const atShell = (over = {}) => tracked({ sessionId: null, stableTitle: 'x@y: ~', ...over });

  it('returns the desktop of a session entered in a window that needs no move', () => {
    // step() подавляет action, когда координаты уже совпадают, и вместе с ним
    // теряется номер стола: окно на месте, но на чужом столе, назад не вернётся.
    const out = desktopOnlyActions({
      prevWindows: [atShell()],
      nextWindows: [tracked()],
      slots,
      actions: [],
    });
    expect(out).toEqual([{ windowId: 1, desktop: 2 }]);
  });

  it('leaves a deliberately placed window on the desktop it was opened on', () => {
    const out = desktopOnlyActions({
      prevWindows: [atShell()],
      nextWindows: [tracked({ byHand: true })],
      slots,
    });
    expect(out).toEqual([]);
  });

  it('stays out of the way when step already emitted a move for that window', () => {
    const out = desktopOnlyActions({
      prevWindows: [atShell()],
      nextWindows: [tracked()],
      slots,
      actions: [{ windowId: 1, bounds: {}, desktop: 2 }],
    });
    expect(out).toEqual([]);
  });

  it('ignores a window that was already bound to the same session', () => {
    const out = desktopOnlyActions({
      prevWindows: [tracked()],
      nextWindows: [tracked()],
      slots,
      actions: [],
    });
    expect(out).toEqual([]);
  });

  it('ignores windows the tracker saw for the first time this tick', () => {
    const out = desktopOnlyActions({
      prevWindows: [],
      nextWindows: [tracked()],
      slots,
      actions: [],
    });
    expect(out).toEqual([]);
  });

  it('ignores a window whose title had not settled yet on the previous tick', () => {
    // Перезапуск демона: на первом тике заголовок ещё не устоялся, на втором
    // окно разом сообщает о привязке. Растащить всё открытое по рабочим столам
    // — совсем не то, чего ждут от перезапуска; на живом прогоне так и уехало
    // окно b2b-kpi со стола 1 на стол 2.
    const out = desktopOnlyActions({
      prevWindows: [tracked({ sessionId: null, stableTitle: null })],
      nextWindows: [tracked()],
      slots,
      actions: [],
    });
    expect(out).toEqual([]);
  });

  it('ignores a slot with no remembered desktop', () => {
    const out = desktopOnlyActions({
      prevWindows: [atShell()],
      nextWindows: [tracked({ sessionId: 'b2' })],
      slots,
      actions: [],
    });
    expect(out).toEqual([]);
  });

  it('ignores an unbound window', () => {
    const out = desktopOnlyActions({
      prevWindows: [tracked()],
      nextWindows: [atShell()],
      slots,
      actions: [],
    });
    expect(out).toEqual([]);
  });
});

describe('layoutFingerprint', () => {
  const state = { version: 1, slots: { a1: { titles: ['x'] } }, lastLayout: ['a1'], updated: 100 };

  it('ignores the updated stamp', () => {
    // Иначе дедупликация записи не работает вообще: updated меняется каждый тик,
    // и демон переписывал бы файл раз в секунду.
    expect(layoutFingerprint(state)).toBe(layoutFingerprint({ ...state, updated: 999 }));
  });

  it('ход lastSeen внутри минуты не меняет, через минуту и смена фокуса — меняют', () => {
    const at = (lastSeen, focusedAt = 0) => layoutFingerprint({ ...state, slots: { a1: { titles: ['x'], lastSeen, focusedAt } } });
    expect(at(600)).toBe(at(659));
    expect(at(600)).not.toBe(at(660));
    expect(at(600)).not.toBe(at(600, 1));
  });

  it('changes when a slot changes', () => {
    expect(layoutFingerprint(state)).not.toBe(
      layoutFingerprint({ ...state, slots: { a1: { titles: ['y'] } } }));
  });

  it('changes when the layout changes', () => {
    expect(layoutFingerprint(state)).not.toBe(layoutFingerprint({ ...state, lastLayout: [] }));
  });
});

describe('unresolvedTitles', () => {
  it('lists settled titles that were not attributed to a session', () => {
    const out = unresolvedTitles([
      { id: 1, stableTitle: 'ccfzf', sessionId: 'a1' },
      { id: 2, stableTitle: 'popstas@pc-virt: ~', sessionId: null },
      { id: 3, stableTitle: null, sessionId: null },
    ]);
    expect(out).toEqual(['popstas@pc-virt: ~']);
  });

  it('reports a title shared by two windows only once', () => {
    const out = unresolvedTitles([
      { id: 1, stableTitle: 'same', sessionId: null },
      { id: 2, stableTitle: 'same', sessionId: null },
    ]);
    expect(out).toEqual(['same']);
  });
});

describe('indexWanted', () => {
  const wt = (stableTitle, sessionId = null) => ({ id: stableTitle, stableTitle, sessionId });

  it('asks for the index when a title it has not seen turns up', () => {
    const out = indexWanted([wt('fresh session')], new Set());
    expect(out.wanted).toBe(true);
    expect([...out.seen]).toEqual(['fresh session']);
  });

  // Окно терминала, сессией Claude не являющееся, непривязанным остаётся
  // навсегда. Спрос по «есть хоть один непривязанный» держал бы срок годности
  // кэша отменённым насовсем, и дамп читался бы с сетевого диска каждую
  // секунду вместо раза в пятнадцать.
  it('stops asking for a title that stays unresolved forever', () => {
    const plain = [wt('PowerShell')];
    const first = indexWanted(plain, new Set());
    expect(first.wanted).toBe(true);
    const second = indexWanted(plain, first.seen);
    expect(second.wanted).toBe(false);
    const third = indexWanted(plain, second.seen);
    expect(third.wanted).toBe(false);
  });

  it('asks again when a new title joins a stale one', () => {
    const stale = indexWanted([wt('PowerShell')], new Set());
    const out = indexWanted([wt('PowerShell'), wt('fresh session')], stale.seen);
    expect(out.wanted).toBe(true);
  });

  it('does not ask for a window that already has a session', () => {
    const out = indexWanted([wt('ccfzf', 'a1')], new Set());
    expect(out.wanted).toBe(false);
    expect([...out.seen]).toEqual([]);
  });
});

describe('focusedSessionIds', () => {
  const windows = [
    { id: 1, sessionId: 'alpha' },
    { id: 2, sessionId: 'beta' },
    { id: 3, sessionId: null },
  ];
  const slots = {
    alpha: { titles: ['work'] },
    beta: { titles: ['other'] },
    'alpha-old': { titles: ['work'] },
    'alpha-older': { titles: ['work'] },
  };

  it('names the session whose window just came to the front', () => {
    expect(focusedSessionIds({ activeWindowId: 2, prevActiveWindowId: 1, windows, slots }))
      .toEqual(['beta']);
  });

  it('marks every slot that shares the focused title', () => {
    // The same work reopened leaves a slot per session id, but only one window
    // with that title is ever on screen — the one being looked at. Leaving the
    // twins out would keep them orange forever.
    expect(focusedSessionIds({ activeWindowId: 1, prevActiveWindowId: 0, windows, slots }).sort())
      .toEqual(['alpha', 'alpha-old', 'alpha-older']);
  });

  it('falls back to the session alone when its slot has no title', () => {
    expect(focusedSessionIds({ activeWindowId: 1, prevActiveWindowId: 0, windows, slots: { alpha: {} } }))
      .toEqual(['alpha']);
  });

  it('stays silent while the same window keeps the focus', () => {
    // Stamping every tick would rewrite the state file once a second for as
    // long as the window sits in front: layoutFingerprint() covers the slots
    // whole, so every stamp is a disk write.
    expect(focusedSessionIds({ activeWindowId: 2, prevActiveWindowId: 2, windows, slots })).toEqual([]);
  });

  it('ignores a window that belongs to no session', () => {
    expect(focusedSessionIds({ activeWindowId: 3, prevActiveWindowId: 1, windows, slots })).toEqual([]);
  });

  it('ignores a foreground window the tracker does not follow', () => {
    expect(focusedSessionIds({ activeWindowId: 99, prevActiveWindowId: 1, windows, slots })).toEqual([]);
  });

  it('ignores an empty foreground handle', () => {
    // GetForegroundWindow returns 0 when the foreground is being handed over.
    expect(focusedSessionIds({ activeWindowId: 0, prevActiveWindowId: 1, windows, slots })).toEqual([]);
  });
});

describe('desktopRelearnTarget', () => {
  const windows = [
    { id: 1, sessionId: 'alpha' },
    { id: 2, sessionId: 'beta' },
    { id: 3, sessionId: null },
  ];
  const slots = {
    alpha: { titles: ['work'], desktop: 2 },
    beta: { titles: ['other'], desktop: null },
    'alpha-old': { titles: ['work'], desktop: 2 },
  };

  it('называет окно, которое только что вышло вперёд', () => {
    expect(desktopRelearnTarget({ activeWindowId: 1, prevActiveWindowId: 9, windows, slots }))
      .toEqual({ windowId: 1, sessionId: 'alpha' });
  });

  it('молчит, пока окно остаётся впереди', () => {
    // Чтение спавнит VirtualDesktop11.exe: раз на переход, а не раз в секунду.
    expect(desktopRelearnTarget({ activeWindowId: 1, prevActiveWindowId: 1, windows, slots }))
      .toBeNull();
  });

  it('не трогает слот, у которого номер стола ещё не читали', () => {
    // Это работа bindings; двойное чтение на одном тике ничего не добавит.
    expect(desktopRelearnTarget({ activeWindowId: 2, prevActiveWindowId: 1, windows, slots }))
      .toBeNull();
  });

  it('пропускает окно без сессии, чужое окно и пустой хэндл', () => {
    expect(desktopRelearnTarget({ activeWindowId: 3, prevActiveWindowId: 1, windows, slots })).toBeNull();
    expect(desktopRelearnTarget({ activeWindowId: 99, prevActiveWindowId: 1, windows, slots })).toBeNull();
    expect(desktopRelearnTarget({ activeWindowId: 0, prevActiveWindowId: 1, windows, slots })).toBeNull();
  });
});

describe('desktopFollowTarget', () => {
  const base = { activeWindowId: 7, startedAt: 1000, nowMs: 1000 + FOLLOW_GRACE_MS + 1 };

  it('уводит вслед за окном, с которым человек работает', () => {
    const moves = [{ windowId: 7, desktop: 2 }];
    expect(desktopFollowTarget({ ...base, moves })).toBe(2);
  });

  it('не трогает вид, когда уехало фоновое окно', () => {
    // Чужое окно, уносимое на свой стол, — не повод выдёргивать человека с
    // того стола, где он сейчас работает.
    const moves = [{ windowId: 8, desktop: 2 }];
    expect(desktopFollowTarget({ ...base, moves })).toBeNull();
  });

  it('молчит на переносе без стола и на пустом списке', () => {
    expect(desktopFollowTarget({ ...base, moves: [{ windowId: 7 }] })).toBeNull();
    expect(desktopFollowTarget({ ...base, moves: [] })).toBeNull();
  });

  it('молчит первые секунды после старта демона', () => {
    // На перезапуске каждое открытое окно привязывается заново и часть из них
    // едет на свой стол; переключать вид на последнее из них — не то, что
    // должен делать поднявшийся трекер позиций.
    const moves = [{ windowId: 7, desktop: 2 }];
    expect(desktopFollowTarget({ ...base, moves, nowMs: 1000 + FOLLOW_GRACE_MS - 1 })).toBeNull();
  });

  it('молчит, когда переднего окна нет', () => {
    const moves = [{ windowId: 0, desktop: 2 }];
    expect(desktopFollowTarget({ ...base, moves, activeWindowId: 0 })).toBeNull();
  });

  it('берёт последний перенос своего окна, если их было несколько', () => {
    const moves = [{ windowId: 7, desktop: 2 }, { windowId: 8, desktop: 1 }, { windowId: 7, desktop: 3 }];
    expect(desktopFollowTarget({ ...base, moves })).toBe(3);
  });
});

describe('relearnedDesktop', () => {
  it('переводит 0-based ответ VirtualDesktop11 в номер слота', () => {
    expect(relearnedDesktop('0')).toBe(1);
    expect(relearnedDesktop(1)).toBe(2);
  });

  it('молчит, когда номер прочитать не удалось', () => {
    // vd11Command отдаёт undefined на непрочитанный вывод и null на stderr —
    // ни то, ни другое не должно затирать запомненный стол нулём или NaN.
    expect(relearnedDesktop(undefined)).toBeNull();
    expect(relearnedDesktop(null)).toBeNull();
    expect(relearnedDesktop('')).toBeNull();
    expect(relearnedDesktop('boom')).toBeNull();
  });
});

describe('recordTick', () => {
  it('успех двигает отметку и обнуляет счётчик неудач', () => {
    const before = { lastTickAt: 100, tickFailures: 3, lastTickError: 'boom' };
    expect(recordTick(before, { ok: true, nowMs: 500 })).toEqual({
      lastTickAt: 500, tickFailures: 0, lastTickError: '',
    });
  });

  it('неудача копит счётчик и не двигает отметку', () => {
    const before = { lastTickAt: 100, tickFailures: 1, lastTickError: '' };
    expect(recordTick(before, { ok: false, error: 'EBUSY', nowMs: 500 })).toEqual({
      lastTickAt: 100, tickFailures: 2, lastTickError: 'EBUSY',
    });
  });

  it('неудача без текста ошибки не роняет вызов', () => {
    const before = emptyTickStats();
    expect(recordTick(before, { ok: false, nowMs: 500 }).lastTickError).toBe('unknown error');
  });
});

describe('claudeWtHealth', () => {
  const base = { startedAt: 0, nowMs: 100000, silenceMs: 60000, graceMs: 60000 };

  it('не запущен — болен', () => {
    const h = claudeWtHealth({ ...base, running: false, lastTickAt: 99000 });
    expect(h.healthy).toBe(false);
    expect(h.reason).toBe('not running');
  });

  it('не запущен — возраста нет', () => {
    // stopClaudeWt() обнуляет startedAt, и разница с началом эпохи давала в
    // логе сторожа «последний тик 1785000000s назад».
    const h = claudeWtHealth({ ...base, running: false, lastTickAt: 0, startedAt: 0 });
    expect(h.ageMs).toBe(0);
  });

  it('тиков ещё не было, грейс не вышел — здоров', () => {
    const h = claudeWtHealth({ ...base, running: true, lastTickAt: 0, startedAt: 70000 });
    expect(h.healthy).toBe(true);
    expect(h.reason).toBe('starting');
  });

  it('грейс вышел, тиков нет — болен', () => {
    const h = claudeWtHealth({ ...base, running: true, lastTickAt: 0, startedAt: 10000 });
    expect(h.healthy).toBe(false);
    expect(h.reason).toBe('no ticks');
    expect(h.ageMs).toBe(90000);
  });

  it('свежий тик — здоров', () => {
    const h = claudeWtHealth({ ...base, running: true, lastTickAt: 99000 });
    expect(h.healthy).toBe(true);
    expect(h.reason).toBe('ok');
    expect(h.ageMs).toBe(1000);
  });

  it('тик старше порога — болен', () => {
    const h = claudeWtHealth({ ...base, running: true, lastTickAt: 30000 });
    expect(h.healthy).toBe(false);
    expect(h.reason).toBe('stale');
    expect(h.ageMs).toBe(70000);
  });
});

describe('isStaleTick', () => {
  it('тик своего поколения — свежий', () => {
    expect(isStaleTick(3, 3)).toBe(false);
  });

  it('тик, переживший перезапуск, — отставший', () => {
    // Зависший тик досчитывается после подъёма сторожем. Не отгородить его —
    // и он запишет дореcтартовое состояние поверх нового, а заодно отметит
    // успешный тик новому поколению, после чего сторож ослепнет навсегда.
    expect(isStaleTick(3, 4)).toBe(true);
  });

  it('ручной тик без поколения не отгораживается', () => {
    expect(isStaleTick(null, 7)).toBe(false);
  });
});

describe('sameTitleSessionIds', () => {
  const slots = {
    alpha: { titles: ['work'] },
    'alpha-old': { titles: ['work'] },
    beta: { titles: ['other'] },
    nameless: { titles: [] },
  };

  it('returns every slot sharing the first title', () => {
    expect(sameTitleSessionIds(slots, 'alpha').sort()).toEqual(['alpha', 'alpha-old']);
  });

  it('returns the session itself when it has no title', () => {
    expect(sameTitleSessionIds(slots, 'nameless')).toEqual(['nameless']);
    expect(sameTitleSessionIds(slots, 'missing')).toEqual(['missing']);
  });
});

describe('unreadFocusedAt', () => {
  it('is one second before the agent record, so the session reads as unseen', () => {
    expect(unreadFocusedAt(1000)).toBe(999);
  });

  it('is zero without an agent record', () => {
    expect(unreadFocusedAt(0)).toBe(0);
  });
});

describe('focus suppression', () => {
  it('swallows the first focus after a mark and forgets it', () => {
    const marks = suppressFocus({}, ['alpha'], 1000);
    expect(marks.alpha).toBe(1000 + FOCUS_SUPPRESS_MS);

    const first = applyFocusSuppression({ marks, ids: ['alpha'], nowMs: 2000 });
    expect(first.ids).toEqual([]);
    expect(first.marks).toEqual({});

    // Пометка одноразовая: следующий переход в окно — уже осознанный.
    const second = applyFocusSuppression({ marks: first.marks, ids: ['alpha'], nowMs: 3000 });
    expect(second.ids).toEqual(['alpha']);
  });

  it('lets through sessions that were never marked', () => {
    const marks = suppressFocus({}, ['alpha'], 1000);
    const out = applyFocusSuppression({ marks, ids: ['beta'], nowMs: 2000 });
    expect(out.ids).toEqual(['beta']);
    expect(out.marks.alpha).toBe(1000 + FOCUS_SUPPRESS_MS);
  });

  it('drops marks that outlived the TTL', () => {
    const marks = suppressFocus({}, ['alpha'], 1000);
    const out = applyFocusSuppression({
      marks, ids: ['alpha'], nowMs: 1000 + FOCUS_SUPPRESS_MS + 1,
    });
    expect(out.ids).toEqual(['alpha']);
    expect(out.marks).toEqual({});
  });

  it('survives being called with nothing at all', () => {
    expect(applyFocusSuppression({ nowMs: 5 })).toEqual({ ids: [], marks: {} });
  });
});

describe('applyPendingUnread', () => {
  const slots = {
    alpha: { titles: ['work'], cwd: '/a', bounds: null, desktop: null, focusedAt: 100, lastSeen: 5 },
    beta: { titles: ['other'], cwd: '/b', bounds: null, desktop: null, focusedAt: 200, lastSeen: 9 },
  };
  const state = { slots, marks: {}, lastLayout: ['alpha'] };

  it('«просмотрено» снимает unreadAt нулём, а не оставляет прежний', () => {
    const marked = { ...state, slots: { ...slots, alpha: { ...slots.alpha, unreadAt: 77 } } };
    const next = applyPendingUnread(marked, { alpha: { focusedAt: 300, unreadAt: 0 } });
    expect(next.slots.alpha.focusedAt).toBe(300);
    expect(next.slots.alpha.unreadAt).toBe(0);
  });

  it('пометка сессии без слота ложится в marks, слот не заводится', () => {
    const next = applyPendingUnread(state, { gamma: { focusedAt: 1, unreadAt: 2 } });
    expect(next.slots).toEqual(slots);
    expect(next.marks).toEqual({ gamma: { focusedAt: 1, unreadAt: 2 } });
    expect(next.lastLayout).toEqual(['alpha']);
  });

  it('слот завёлся — отметка переезжает в него и уходит из marks', () => {
    const next = applyPendingUnread({ ...state, marks: { alpha: { focusedAt: 40, unreadAt: 150 } } });
    expect(next.slots.alpha).toMatchObject({ focusedAt: 100, unreadAt: 150 });
    expect(next.marks).toEqual({});
    const later = applyPendingUnread({ ...state, marks: { alpha: { focusedAt: 500, unreadAt: 0 } } });
    expect(later.slots.alpha.focusedAt).toBe(500);
  });

  it('свежая пометка сильнее переезжающей отметки', () => {
    const next = applyPendingUnread(
      { ...state, marks: { alpha: { focusedAt: 40, unreadAt: 150 } } },
      { alpha: { focusedAt: 300, unreadAt: 0 } },
    );
    expect(next.slots.alpha).toMatchObject({ focusedAt: 300, unreadAt: 0 });
  });

  it('leaves the rest of the slot and neighbouring slots untouched', () => {
    const next = applyPendingUnread(state, { alpha: { focusedAt: 42, unreadAt: 50 } });
    expect(next.slots.alpha).toEqual({ ...slots.alpha, focusedAt: 42, unreadAt: 50 });
    expect(next.slots.beta).toBe(slots.beta);
  });

  it('отметка меняет отпечаток — иначе она не дойдёт до диска', () => {
    const next = applyPendingUnread(state, { gamma: { focusedAt: 1, unreadAt: 2 } });
    expect(layoutFingerprint(next)).not.toBe(layoutFingerprint(state));
  });
});

describe('sessionMark', () => {
  it('unread: focusedAt на секунду до записи агента, unreadAt — сейчас', () => {
    expect(sessionMark('unread', { updated: 1000, nowSec: 2000 })).toEqual({ focusedAt: 999, unreadAt: 2000 });
  });
  it('unread без записи агента — гасить нечего', () => {
    expect(sessionMark('unread', { updated: 0, nowSec: 2000 })).toBeNull();
  });
  it('seen: focusedAt сейчас, unreadAt снят — записи агента не нужно', () => {
    expect(sessionMark('seen', { updated: 0, nowSec: 2000 })).toEqual({ focusedAt: 2000, unreadAt: 0 });
  });
  it('чужой вид — null', () => {
    expect(sessionMark('bogus', { updated: 5, nowSec: 6 })).toBeNull();
  });
});
