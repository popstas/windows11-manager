import { describe, it, expect, vi } from 'vitest';
import { claudeCommands } from './claude-commands.js';

const SESSION = { id: 'abc', windowId: 42, open: true, agentState: 'review' };

function deps(overrides = {}) {
  return {
    winMan: {
      claudeWtSessions: vi.fn().mockReturnValue({ ok: true, sessions: [SESSION] }),
      getWindowById: vi.fn().mockReturnValue({ id: 42 }),
      focusWindowById: vi.fn().mockReturnValue(true),
      // Столы этот модуль больше не трогает сам: попытку фокуса и, если она не
      // удалась, переход держит focusTerminalWindow — там же, где живёт
      // бесплатная проверка «окно уже переднее».
      focusTerminalWindow: vi.fn().mockResolvedValue(true),
      // GetForegroundWindow: по умолчанию окно сессии и правда переднее.
      getActiveWindowId: vi.fn().mockReturnValue(42),
      markSessionUnread: vi.fn().mockReturnValue({ ok: true, ids: ['abc'] }),
      restoreSnapshot: vi.fn().mockResolvedValue({ restored: ['abc'], skipped: [] }),
      restoreClaudeSessions: vi.fn().mockResolvedValue({ restored: ['abc'], skipped: [] }),
      arrangeClaudeWindows: vi.fn().mockResolvedValue({ ok: true, placed: 2 }),
      openClaudeProject: vi.fn().mockResolvedValue({ ok: true, action: 'focus' }),
      resumeClaudeSession: vi.fn().mockResolvedValue({ ok: true, action: 'resume', sessionId: 'zzz' }),
      openAgentInDir: vi.fn(async (id) => ({ ok: true, action: `${id}-new` })),
      openNewSession: vi.fn().mockResolvedValue({ ok: true, action: 'spawn', sessionId: 'u-1', name: 'task-a' }),
      virtualDesktop: {
        GetWindowDesktopNumber: vi.fn().mockResolvedValue(1),
        GoToDesktopNumber: vi.fn().mockResolvedValue(undefined),
      },
      ...overrides.winMan,
    },
    log: overrides.log ?? vi.fn(),
    notify: overrides.notify ?? vi.fn(),
    slots: overrides.slots ?? (() => [{ slot: 1, id: 'abc' }]),
    sleep: overrides.sleep ?? (async () => {}),
  };
}

describe('claude-focus', () => {
  it('поднимает окно живой сессии', async () => {
    const d = deps();
    await claudeCommands(d)['claude-focus']({ id: 'abc' });
    expect(d.winMan.focusTerminalWindow).toHaveBeenCalledWith(42, expect.any(Function));
    expect(d.winMan.restoreClaudeSessions).not.toHaveBeenCalled();
  });

  it('принимает голый id строкой', async () => {
    const d = deps();
    await claudeCommands(d)['claude-focus']('abc');
    expect(d.winMan.focusTerminalWindow).toHaveBeenCalledWith(42, expect.any(Function));
  });

  it('удавшееся восстановление оставляет след в журнале', async () => {
    // Слова те же, что были в windows-mqtt/src/modules/windows.js: успех был
    // единственным исходом, о котором не сообщал никто.
    const d = deps({ winMan: { getWindowById: vi.fn().mockReturnValue(null) } });
    await claudeCommands(d)['claude-focus']({ id: 'abc' });
    expect(d.log).toHaveBeenCalledWith('claude-wt restored 1, skipped 0');
    expect(d.notify).not.toHaveBeenCalled();
  });

  it('сообщает человеку о неизвестной сессии', async () => {
    const d = deps();
    await claudeCommands(d)['claude-focus']({ id: 'zzz' });
    expect(d.notify).toHaveBeenCalledWith(expect.stringContaining('zzz'));
    expect(d.winMan.focusTerminalWindow).not.toHaveBeenCalled();
  });

  // Прежние два теста стерегли здесь порядок «сначала стол, потом фокус» и
  // молчание при неизвестном столе. Оба переехали в focusTerminalWindow вместе
  // с самой логикой: этот модуль больше не спрашивает у VirtualDesktop11.exe
  // ничего, а запуск того процесса стоил 208 мс на каждый перевод фокуса — по
  // два на окно, которое чаще всего и так на текущем столе.
  it('список сессий читается кратким — состояние агента фокусу не нужно', async () => {
    // Прогресс и мета лежат на сетевом диске, файл на сессию: 1.43 с замером
    // на popstas-pc против 19 мс на всё остальное. Решается здесь «открыто ли
    // окно», и на это они не влияют никак — а ждал их человек на каждом
    // выборе уже открытой сессии.
    const d = deps();
    await claudeCommands(d)['claude-focus']({ id: 'abc' });
    expect(d.winMan.claudeWtSessions).toHaveBeenCalledWith(
      expect.objectContaining({ brief: true }),
    );
  });

  it('сам столов не трогает — за него это делает focusTerminalWindow', async () => {
    const d = deps();
    await claudeCommands(d)['claude-focus']({ id: 'abc' });
    expect(d.winMan.virtualDesktop.GetWindowDesktopNumber).not.toHaveBeenCalled();
    expect(d.winMan.virtualDesktop.GoToDesktopNumber).not.toHaveBeenCalled();
  });

  it('говорит про окно не на экране, когда фокус не дошёл', async () => {
    const d = deps({ winMan: { focusTerminalWindow: vi.fn().mockResolvedValue(false) } });
    await claudeCommands(d)['claude-focus']({ id: 'abc' });
    expect(d.log).toHaveBeenCalledWith(expect.stringContaining('is not on screen'), 'warn');
  });
});

// Ответ по существу — его читает CLI claude-wt агента: `200 {"ok":true}` без
// проверки был бы молчаливым успехом. Пикер тело 2xx не читает, ему всё равно.
describe('claude-focus: ответ и режим «только поднять»', () => {
  it('focus raiseOnly без окна — отказ no window и restore не зовётся', async () => {
    const d = deps({ winMan: { getWindowById: vi.fn().mockReturnValue(null) } });
    const res = await claudeCommands(d)['claude-focus']({ id: 'abc', raiseOnly: true });
    expect(res).toEqual({ ok: false, reason: 'no window' });
    expect(d.winMan.restoreClaudeSessions).not.toHaveBeenCalled();
    expect(d.winMan.resumeClaudeSession).not.toHaveBeenCalled();
    expect(d.winMan.focusTerminalWindow).not.toHaveBeenCalled();
  });

  it('focus raiseOnly у закрытой сессии — тоже no window', async () => {
    // Слот есть, окна у него нет: chooseAction смотрит и на open.
    const closed = { ...SESSION, open: false };
    const d = deps({ winMan: { claudeWtSessions: vi.fn().mockReturnValue({ ok: true, sessions: [closed] }) } });
    const res = await claudeCommands(d)['claude-focus']({ id: 'abc', raiseOnly: true });
    expect(res).toEqual({ ok: false, reason: 'no window' });
    expect(d.winMan.restoreClaudeSessions).not.toHaveBeenCalled();
  });

  it('focus с окном отдаёт foreground', async () => {
    const d = deps();
    expect(await claudeCommands(d)['claude-focus']({ id: 'abc', raiseOnly: true }))
      .toEqual({ ok: true, action: 'focus', foreground: true });
    const late = deps({ winMan: { focusTerminalWindow: vi.fn().mockResolvedValue(false) } });
    expect(await claudeCommands(late)['claude-focus']({ id: 'abc', raiseOnly: true }))
      .toEqual({ ok: true, action: 'focus', foreground: false });
  });

  it('foreground — по переднему окну, а не по ответу focusTerminalWindow', async () => {
    // Медленная ветка focusTerminalWindow (переход стола, отказ Windows в фокусе)
    // отвечает true, едва окно существует. Переднее окно проверяется здесь.
    const d = deps({ winMan: { getActiveWindowId: vi.fn().mockReturnValue(7) } });
    expect(await claudeCommands(d)['claude-focus']({ id: 'abc', raiseOnly: true }))
      .toEqual({ ok: true, action: 'focus', foreground: false });
    expect(d.log).toHaveBeenCalledWith(expect.stringContaining('is not on screen'), 'warn');
  });

  it('после перехода стола окно получает время выйти вперёд', async () => {
    const active = vi.fn().mockReturnValueOnce(7).mockReturnValue(42);
    const sleep = vi.fn(async () => {});
    const d = deps({ winMan: { getActiveWindowId: active }, sleep });
    expect(await claudeCommands(d)['claude-focus']({ id: 'abc', raiseOnly: true }))
      .toEqual({ ok: true, action: 'focus', foreground: true });
    expect(sleep).toHaveBeenCalled();
  });

  it('focus без raiseOnly с окном тоже отдаёт foreground', async () => {
    const d = deps();
    expect(await claudeCommands(d)['claude-focus']({ id: 'abc' }))
      .toEqual({ ok: true, action: 'focus', foreground: true });
  });

  it('focus неизвестной сессии — ok:false с причиной', async () => {
    const d = deps();
    const res = await claudeCommands(d)['claude-focus']({ id: 'zzz', raiseOnly: true });
    expect(res).toEqual({ ok: false, reason: 'unknown session zzz' });
    expect(d.winMan.focusTerminalWindow).not.toHaveBeenCalled();
  });

  it('focus с нечитаемым списком сессий — ok:false с причиной', async () => {
    const d = deps({ winMan: { claudeWtSessions: vi.fn().mockReturnValue({ ok: false, reason: 'disabled' }) } });
    expect(await claudeCommands(d)['claude-focus']({ id: 'abc' })).toEqual({ ok: false, reason: 'disabled' });
  });

  it('focus без id — ok:false, а не молчаливый успех', async () => {
    const d = deps();
    expect(await claudeCommands(d)['claude-focus']({})).toEqual({ ok: false, reason: 'no id' });
    expect(d.winMan.claudeWtSessions).not.toHaveBeenCalled();
  });

  it('raiseOnly строкой не считается — только настоящий true', async () => {
    // Иначе {"raiseOnly":"false"} молча включил бы режим; без режима — прежний restore.
    const d = deps({ winMan: { getWindowById: vi.fn().mockReturnValue(null) } });
    await claudeCommands(d)['claude-focus']({ id: 'abc', raiseOnly: 'false' });
    expect(d.winMan.restoreClaudeSessions).toHaveBeenCalledWith({ sessionIds: ['abc'] });
  });

  it('focus без raiseOnly без окна — прежний restore', async () => {
    // Сторож обратной совместимости: пикер, панель и доска шлют {id} без поля.
    const d = deps({ winMan: { getWindowById: vi.fn().mockReturnValue(null) } });
    const res = await claudeCommands(d)['claude-focus']({ id: 'abc' });
    expect(d.winMan.restoreClaudeSessions).toHaveBeenCalledWith({ sessionIds: ['abc'] });
    expect(res).toEqual({ ok: true, action: 'restore' });
  });

  it('claude-focus-slot по-прежнему восстанавливает закрытое окно', async () => {
    const d = deps({ winMan: { getWindowById: vi.fn().mockReturnValue(null) } });
    await claudeCommands(d)['claude-focus-slot']({ slot: 1 });
    expect(d.winMan.restoreClaudeSessions).toHaveBeenCalledWith({ sessionIds: ['abc'] });
  });
});

describe('claude-focus-slot', () => {
  it('переводит номер строки в id по последней раскладке', async () => {
    const d = deps();
    await claudeCommands(d)['claude-focus-slot']('1');
    expect(d.winMan.focusTerminalWindow).toHaveBeenCalledWith(42, expect.any(Function));
  });

  it('принимает {slot: N}', async () => {
    const d = deps();
    await claudeCommands(d)['claude-focus-slot']({ slot: 1 });
    expect(d.winMan.focusTerminalWindow).toHaveBeenCalledWith(42, expect.any(Function));
  });

  it('молчит на пустой строке', async () => {
    const d = deps({ slots: () => [{ slot: 1, id: null }] });
    await claudeCommands(d)['claude-focus-slot']('1');
    expect(d.winMan.focusTerminalWindow).not.toHaveBeenCalled();
    expect(d.log).toHaveBeenCalledWith(expect.stringContaining('slot 1 is empty'), 'warn');
  });
});

describe('claude-session-unread', () => {
  it('возвращает сессию в непросмотренное', async () => {
    const d = deps();
    await claudeCommands(d)['claude-session-unread']({ id: 'abc' });
    expect(d.winMan.markSessionUnread).toHaveBeenCalledWith('abc');
  });

  it('сообщает человеку об отказе', async () => {
    const d = deps({ winMan: { markSessionUnread: vi.fn().mockReturnValue({ ok: false, reason: 'нет состояния' }) } });
    await claudeCommands(d)['claude-session-unread']({ id: 'abc' });
    expect(d.notify).toHaveBeenCalledWith(expect.stringContaining('нет состояния'));
  });
});

describe('claude-project-type', () => {
  it('отдаёт тело setProjectType и возвращает его ответ', () => {
    const setProjectType = vi.fn().mockReturnValue({ ok: true, cwd: '/p/a', type: 'work', added: true, changed: true });
    const d = { ...deps(), setProjectType };
    expect(claudeCommands(d)['claude-project-type']('{"cwd":"/p/a","type":"work"}'))
      .toEqual({ ok: true, cwd: '/p/a', type: 'work', added: true, changed: true });
    expect(setProjectType).toHaveBeenCalledWith('{"cwd":"/p/a","type":"work"}');
    expect(d.log).toHaveBeenCalledWith(expect.stringContaining('added to claudeWt.projects'));
  });

  it('отказ — в журнал и человеку, ответ {ok:false, reason}', () => {
    const setProjectType = vi.fn().mockReturnValue({ ok: false, reason: 'type none is reserved' });
    const d = { ...deps(), setProjectType };
    expect(claudeCommands(d)['claude-project-type']({ cwd: '/p/a', type: 'none' })).toEqual({ ok: false, reason: 'type none is reserved' });
    expect(d.log).toHaveBeenCalledWith(expect.stringContaining('type none is reserved'), 'warn');
    expect(d.notify).toHaveBeenCalledWith(expect.stringContaining('type none is reserved'));
  });
});

describe('claude-snapshot-restore', () => {
  it('по умолчанию берёт последний снимок', async () => {
    const d = deps();
    await claudeCommands(d)['claude-snapshot-restore']('');
    expect(d.winMan.restoreSnapshot).toHaveBeenCalledWith({ id: 'last', sessionIds: [] });
  });

  it('сообщает, когда восстанавливать нечего', async () => {
    const d = deps({ winMan: { restoreSnapshot: vi.fn().mockResolvedValue({ restored: [], skipped: [] }) } });
    // Обработчик отвечает хвостом (I-3): notify зовётся после того, как
    // winMan.restoreSnapshot() доразрешится, а не до возврата из обработчика.
    await claudeCommands(d)['claude-snapshot-restore']('last');
    await vi.waitFor(() => expect(d.notify).toHaveBeenCalledWith(expect.stringContaining('нечего восстанавливать')));
  });

  it('отвечает раньше, чем доразрешится восстановление — потолок http-транспорта пикера меньше launchPlan', async () => {
    // manager_http.rs держит 5 секунд на всю просьбу, а launchPlan (restore.js)
    // может занимать 10-30 секунд на снимке из нескольких сессий: синхронный
    // await отвечал бы «refused» там, где восстановление удалось бы.
    let resolveRestore;
    const pending = new Promise((resolve) => { resolveRestore = resolve; });
    const d = deps({ winMan: { restoreSnapshot: vi.fn().mockReturnValue(pending) } });
    await claudeCommands(d)['claude-snapshot-restore']('last');
    expect(d.log).not.toHaveBeenCalled();
    resolveRestore({ restored: ['abc'], skipped: [] });
    await vi.waitFor(() => expect(d.log).toHaveBeenCalledWith(expect.stringContaining('restored 1')));
  });

  it('ошибка восстановления не роняет процесс и уходит в лог хвостом', async () => {
    const d = deps({ winMan: { restoreSnapshot: vi.fn().mockRejectedValue(new Error('boom')) } });
    await claudeCommands(d)['claude-snapshot-restore']('last');
    await vi.waitFor(() => expect(d.log).toHaveBeenCalledWith(expect.stringContaining('boom'), 'error'));
    expect(d.notify).toHaveBeenCalledWith(expect.stringContaining('boom'));
  });
});

describe('claude-session-open', () => {
  const PROJECT = { id: 'zzz', action: 'terminal', cwd: '/p/site' };

  it('действие terminal поднимает окно, а не открывает второе', async () => {
    const d = deps();
    await claudeCommands(d)['claude-session-open']({ id: 'abc', action: 'terminal' });
    expect(d.winMan.focusTerminalWindow).toHaveBeenCalledWith(42, expect.any(Function));
    expect(d.winMan.openClaudeProject).not.toHaveBeenCalled();
  });

  it('стол и фокус отдаёт focusTerminalWindow, а не разбирает сам', async () => {
    // Фокус с чужого стола Windows отдаёт молча и без результата, и порядок
    // «сначала стол, потом фокус» по-прежнему обязателен — но живёт он теперь
    // в одном месте на оба пути, вместе с бесплатной проверкой «окно уже
    // переднее», ради которой запуск VirtualDesktop11.exe чаще всего не нужен.
    const d = deps();
    await claudeCommands(d)['claude-session-open']({ id: 'abc', action: 'terminal' });
    expect(d.winMan.focusTerminalWindow).toHaveBeenCalledWith(42, expect.any(Function));
    expect(d.winMan.virtualDesktop.GetWindowDesktopNumber).not.toHaveBeenCalled();
  });

  it('знакомую сессию с закрытым окном возвращает восстановлением, а не новым терминалом', async () => {
    // Восстановление поднимает ту же сессию (`claude --resume {id}`) на её
    // прежнее место и с тем же профилем; терминал по каталогу дал бы вместо
    // неё пустую новую.
    const d = deps({ winMan: { getWindowById: vi.fn().mockReturnValue(null) } });
    await claudeCommands(d)['claude-session-open']({ ...PROJECT, id: 'abc' });
    expect(d.winMan.restoreClaudeSessions).toHaveBeenCalledWith({ sessionIds: ['abc'] });
    expect(d.winMan.openClaudeProject).not.toHaveBeenCalled();
  });

  it('просьба «не расставлять» доезжает до восстановления, а ветку не меняет', async () => {
    // Ветку эта просьба когда-то отменяла: восстановление курсора не получало
    // вовсе и **тем и занималось**, что возвращало окно в запомненные границы,
    // — то есть Ctrl+Enter в пикере окно всё равно уводил (живой случай
    // 2026-08-20). Теперь курсор туда доезжает, и второй дороги к тому же
    // результату не нужно: две дороги разошлись бы молча.
    const d = deps({ winMan: { getWindowById: vi.fn().mockReturnValue(null) } });
    const cursor = { x: 2560, y: 300 };
    await claudeCommands(d)['claude-session-open']({
      ...PROJECT, id: 'abc', cursor, noAutoplace: true,
    });
    expect(d.winMan.restoreClaudeSessions).toHaveBeenCalledWith({
      sessionIds: ['abc'], cursor: { ...cursor, noAutoplace: true },
    });
    expect(d.winMan.resumeClaudeSession).not.toHaveBeenCalled();
  });

  it('у живого окна просьба ветку не меняет: подъём — не открытие', async () => {
    // Ставить нечего, а второе окно той же сессии человек не просил.
    const d = deps();
    await claudeCommands(d)['claude-session-open']({
      id: 'abc', action: 'terminal', cursor: { x: 10, y: 20 }, noAutoplace: true,
    });
    expect(d.winMan.focusTerminalWindow).toHaveBeenCalledWith(42, expect.any(Function));
    expect(d.winMan.resumeClaudeSession).not.toHaveBeenCalled();
    expect(d.winMan.restoreClaudeSessions).not.toHaveBeenCalled();
  });

  it('названный галкой экран восстановление тоже получает', async () => {
    // Ради этого задача и заводилась: галка `openOnActiveDisplay` действовала
    // только у сессий без слота и у строк проектов — то есть через раз и
    // молча, потому что ответа у публикации нет.
    const d = deps({ winMan: { getWindowById: vi.fn().mockReturnValue(null) } });
    await claudeCommands(d)['claude-session-open']({
      ...PROJECT, id: 'abc', cursor: { x: 2560, y: 300 },
    });
    expect(d.winMan.restoreClaudeSessions).toHaveBeenCalledWith({
      sessionIds: ['abc'], cursor: { x: 2560, y: 300, noAutoplace: false },
    });
    expect(d.winMan.resumeClaudeSession).not.toHaveBeenCalled();
  });

  it('сессию без слота поднимает по id, а не заводит чистую в её каталоге', async () => {
    // Живой случай 2026-08-17: окно сессии стоит на мак мини, слота на Windows
    // у неё нет и не было. Каталог тут известен, и раньше просьба уходила в
    // `openClaudeProject` — человек получал пустую `claude -n` вместо своей
    // сессии, причём молча: ответа у публикации в MQTT нет.
    const d = deps();
    await claudeCommands(d)['claude-session-open'](PROJECT);
    expect(d.winMan.resumeClaudeSession).toHaveBeenCalledWith({ id: 'zzz', cwd: '/p/site' });
    expect(d.winMan.openClaudeProject).not.toHaveBeenCalled();
    expect(d.notify).not.toHaveBeenCalled();
  });

  it('сессию без слота поднимает и вовсе без каталога — id хватает', async () => {
    // Каталог в этой ветке нужен только ради профиля терминала: шаблон
    // возобновления (`ccfzf --session {id}`) знает конфиг, а не просьба.
    const d = deps();
    await claudeCommands(d)['claude-session-open']({ id: 'zzz', action: 'terminal' });
    expect(d.winMan.resumeClaudeSession).toHaveBeenCalledWith({ id: 'zzz' });
    expect(d.winMan.openClaudeProject).not.toHaveBeenCalled();
  });

  it('отказ возобновления доходит до человека', async () => {
    const d = deps({
      winMan: {
        resumeClaudeSession: vi.fn().mockResolvedValue({ ok: false, reason: 'claudeWt.launch.args is empty' }),
      },
    });
    await claudeCommands(d)['claude-session-open'](PROJECT);
    expect(d.notify).toHaveBeenCalledWith(expect.stringContaining('launch.args'));
  });

  it('упавшее возобновление тоже слышно, а не только в журнале', async () => {
    const d = deps({
      winMan: {
        resumeClaudeSession: vi.fn().mockRejectedValue(new Error('wt.exe not found')),
      },
    });
    await claudeCommands(d)['claude-session-open'](PROJECT);
    expect(d.log).toHaveBeenCalledWith(expect.stringContaining('wt.exe not found'), 'error');
    expect(d.notify).toHaveBeenCalledWith(expect.stringContaining('wt.exe not found'));
  });

  it('нечитаемый список сессий не мешает поднять сессию по id', async () => {
    // Список — это про слоты; шаблон возобновления лежит в конфиге и от списка
    // не зависит. Но о поломке надо сказать: молча она неотличима от «сессии
    // тут нет», а это обычное дело.
    const d = deps({
      winMan: { claudeWtSessions: vi.fn().mockReturnValue({ ok: false, reason: 'statePath is not set' }) },
    });
    await claudeCommands(d)['claude-session-open'](PROJECT);
    expect(d.log).toHaveBeenCalledWith(expect.stringContaining('statePath is not set'), 'warn');
    expect(d.winMan.resumeClaudeSession).toHaveBeenCalledWith({ id: 'zzz', cwd: '/p/site' });
  });

  it('открывает проект и без id — по одному каталогу', async () => {
    const d = deps();
    await claudeCommands(d)['claude-session-open']({ action: 'terminal', cwd: '/p/home' });
    expect(d.winMan.openClaudeProject).toHaveBeenCalledWith({ cwd: '/p/home', name: 'home' });
  });

  it('точка курсора доезжает до всех трёх дорог, кончающихся новым окном', async () => {
    // Экран для нового окна называет пикер: он один знает, где сейчас смотрит
    // человек. Забудь любую из трёх дорог — галка работала бы через раз, и
    // объяснить это было бы нечем: ответа у публикации нет.
    const cursor = { x: 2560, y: 300 };
    const at = { ...cursor, noAutoplace: false };
    const project = deps();
    await claudeCommands(project)['claude-session-open']({ action: 'terminal', cwd: '/p/home', cursor });
    expect(project.winMan.openClaudeProject)
      .toHaveBeenCalledWith({ cwd: '/p/home', name: 'home', cursor: at });

    const fresh = deps();
    await claudeCommands(fresh)['claude-session-open']({
      action: 'terminal-new', cwd: '/p/site', name: 'site-2', cursor,
    });
    expect(fresh.winMan.openClaudeProject).toHaveBeenCalledWith({
      cwd: '/p/site', name: 'site-2', reuseOpen: false, cursor: at,
    });

    const resumed = deps();
    await claudeCommands(resumed)['claude-session-open']({ ...PROJECT, cursor });
    expect(resumed.winMan.resumeClaudeSession).toHaveBeenCalledWith({
      id: 'zzz', cwd: '/p/site', cursor: at,
    });
  });

  it('просьба «не расставлять» доезжает теми же тремя дорогами', async () => {
    // Ctrl на строке пикера: окно встаёт под курсором и остаётся там. Ключ
    // едет рядом с точкой, и забудь мы его на одной из дорог — модификатор
    // работал бы через раз: строка сессии слушалась бы, а строка проекта нет.
    const cursor = { x: 2560, y: 300 };
    const pinned = { ...cursor, noAutoplace: true };
    const project = deps();
    await claudeCommands(project)['claude-session-open']({
      action: 'terminal', cwd: '/p/home', cursor, noAutoplace: true,
    });
    expect(project.winMan.openClaudeProject)
      .toHaveBeenCalledWith({ cwd: '/p/home', name: 'home', cursor: pinned });

    const fresh = deps();
    await claudeCommands(fresh)['claude-session-open']({
      action: 'terminal-new', cwd: '/p/site', name: 'site-2', cursor, noAutoplace: true,
    });
    expect(fresh.winMan.openClaudeProject).toHaveBeenCalledWith({
      cwd: '/p/site', name: 'site-2', reuseOpen: false, cursor: pinned,
    });

    const resumed = deps();
    await claudeCommands(resumed)['claude-session-open']({ ...PROJECT, cursor, noAutoplace: true });
    expect(resumed.winMan.resumeClaudeSession).toHaveBeenCalledWith({
      id: 'zzz', cwd: '/p/site', cursor: pinned,
    });
  });

  it('мусор вместо точки не доезжает до окна', async () => {
    // Тело пишет чужая машина. Строка или NaN здесь означали бы окно,
    // поставленное неизвестно куда, — а сказать об этом было бы некому.
    const d = deps();
    await claudeCommands(d)['claude-session-open']({
      action: 'terminal', cwd: '/p/home', cursor: { x: '10', y: 20 },
    });
    expect(d.winMan.openClaudeProject).toHaveBeenCalledWith({ cwd: '/p/home', name: 'home' });
  });

  it('поднятое окно точка не двигает: просьба про новые окна', async () => {
    const d = deps();
    await claudeCommands(d)['claude-session-open']({
      id: 'abc', action: 'terminal', cursor: { x: 2560, y: 300 },
    });
    expect(d.winMan.focusTerminalWindow).toHaveBeenCalledWith(42, expect.any(Function));
    expect(d.winMan.openClaudeProject).not.toHaveBeenCalled();
  });

  it('terminal-new заводит сессию, не поднимая открытую', async () => {
    // `^N` в пикере нажимают именно потому, что сессия уже есть: искать её
    // здесь значило бы поднять ту самую, рядом с которой просили открыть новую.
    const d = deps();
    await claudeCommands(d)['claude-session-open']({
      action: 'terminal-new', cwd: '/p/site', name: 'site-2',
    });
    expect(d.winMan.openClaudeProject).toHaveBeenCalledWith({
      cwd: '/p/site', name: 'site-2', reuseOpen: false,
    });
    expect(d.winMan.focusTerminalWindow).not.toHaveBeenCalled();
  });

  it('terminal-new везёт модель', async () => {
    const d = deps();
    await claudeCommands(d)['claude-session-open']({
      action: 'terminal-new', cwd: '/p/site', name: 'site-2', model: 'sonnet',
    });
    expect(d.winMan.openClaudeProject).toHaveBeenCalledWith({
      cwd: '/p/site', name: 'site-2', reuseOpen: false, model: 'sonnet',
    });
  });

  it('terminal-new с кривой моделью - отказ 400 вслух, окна нет', async () => {
    // Тело http без авторизации: модель с символами шелла не должна дойти до команды.
    for (const model of ['sonnet; rm', '$(x)', "a'b", '--resume', 7]) {
      const d = deps();
      const res = await claudeCommands(d)['claude-session-open']({
        action: 'terminal-new', cwd: '/p/site', model,
      });
      expect(res).toEqual({ httpStatus: 400, error: expect.stringContaining('model') });
      expect(d.winMan.openClaudeProject).not.toHaveBeenCalled();
      expect(d.notify).toHaveBeenCalled();
    }
  });

  it('terminal-prompt заводит новую сессию и везёт промпт base64-ом', async () => {
    // `/p <проект> <промпт>` в пикере: новая сессия, открытую не ищем, а
    // промпт до шелла едет только base64-ом — сито знаков здесь не нужно.
    const d = deps();
    const prompt = `fix "it"; $HOME\nёж`;
    await claudeCommands(d)['claude-session-open']({
      action: 'terminal-prompt', cwd: '/p/site', name: 'site-2', prompt,
    });
    expect(d.winMan.openClaudeProject).toHaveBeenCalledWith({
      cwd: '/p/site', name: 'site-2', reuseOpen: false,
      promptB64: Buffer.from(prompt, 'utf8').toString('base64'),
    });
    expect(d.winMan.focusTerminalWindow).not.toHaveBeenCalled();
  });

  it('terminal-prompt с nameText открывает сессию с посчитанным именем', async () => {
    const d = deps();
    d.winMan.suggestSessionName = vi.fn().mockResolvedValue('krisp-check-head');
    await claudeCommands(d)['claude-session-open']({
      action: 'terminal-prompt', cwd: '/p/site', prompt: '/do-task X, /head-session', nameText: ' X ', nameHead: true,
    });
    expect(d.winMan.suggestSessionName).toHaveBeenCalledWith('X', true);
    expect(d.winMan.openClaudeProject.mock.lastCall[0]).toMatchObject({ name: 'krisp-check-head' });
  });

  it('terminal-prompt: имя не вышло, нет nameText или имя названо - как раньше', async () => {
    const d = deps();
    d.winMan.suggestSessionName = vi.fn().mockResolvedValue('');
    const cmd = claudeCommands(d)['claude-session-open'];
    const body = { action: 'terminal-prompt', cwd: '/p/site', prompt: 'hi' };
    const plain = { cwd: '/p/site', reuseOpen: false, promptB64: 'aGk=' };
    const res = await cmd({ ...body, nameText: 'X' });
    expect(res).toEqual({ action: 'focus' });
    expect(d.winMan.openClaudeProject.mock.lastCall[0]).toEqual({ ...plain, name: 'site' });
    const failed = d.winMan.openClaudeProject.mock.lastCall[0];
    expect(d.notify).not.toHaveBeenCalled();
    d.winMan.suggestSessionName.mockClear();
    await cmd(body);
    expect(d.winMan.openClaudeProject.mock.lastCall[0]).toEqual(failed);
    await cmd({ ...body, name: 'site-2', nameText: 'X' });
    expect(d.winMan.suggestSessionName).not.toHaveBeenCalled();
  });

  it('terminal-prompt с background: true доводит флаг и отметчика до openClaudeProject', async () => {
    const d = deps();
    const marks = { isBackground: vi.fn(), markBackground: vi.fn() };
    const cmd = claudeCommands({ ...d, marks })['claude-session-open'];
    const body = { action: 'terminal-prompt', cwd: '/p/site', name: 'site-2', prompt: 'hi' };
    await cmd({ ...body, background: true });
    expect(d.winMan.openClaudeProject).toHaveBeenLastCalledWith(expect.objectContaining({
      background: true, markBackground: marks.markBackground,
    }));
    await cmd({ ...body, background: 'yes' });
    expect(d.winMan.openClaudeProject.mock.lastCall[0]).not.toHaveProperty('background');
  });

  it('terminal-prompt с model доводит до openClaudeProject и промпт, и модель, и background', async () => {
    const d = deps();
    const marks = { isBackground: vi.fn(), markBackground: vi.fn() };
    const cmd = claudeCommands({ ...d, marks })['claude-session-open'];
    const body = { action: 'terminal-prompt', cwd: '/p/site', name: 'site-2', prompt: 'hi', model: 'opus' };
    const opts = { cwd: '/p/site', name: 'site-2', reuseOpen: false, promptB64: 'aGk=', model: 'opus' };
    await cmd(body);
    expect(d.winMan.openClaudeProject).toHaveBeenLastCalledWith(opts);
    await cmd({ ...body, background: true });
    expect(d.winMan.openClaudeProject).toHaveBeenLastCalledWith({
      ...opts, background: true, markBackground: marks.markBackground,
    });
  });

  it.each(['opus; rm', '--resume', 7])('terminal-prompt с моделью %j - 400, окно не открыто', async (model) => {
    const d = deps();
    const res = await claudeCommands(d)['claude-session-open']({
      action: 'terminal-prompt', cwd: '/p/site', prompt: 'hi', model,
    });
    expect(res).toEqual({ httpStatus: 400, error: expect.stringContaining('model') });
    expect(d.winMan.openClaudeProject).not.toHaveBeenCalled();
  });

  it('terminal-prompt везёт effort, без него поля прежние', async () => {
    const d = deps();
    const cmd = claudeCommands(d)['claude-session-open'];
    const body = { action: 'terminal-prompt', cwd: '/p/site', name: 'site-2', prompt: 'hi' };
    const plain = { cwd: '/p/site', name: 'site-2', reuseOpen: false, promptB64: 'aGk=' };
    await cmd({ ...body, effort: 'low' });
    expect(d.winMan.openClaudeProject).toHaveBeenLastCalledWith({ ...plain, effort: 'low' });
    await cmd(body);
    expect(d.winMan.openClaudeProject.mock.lastCall[0]).toEqual(plain);
    expect(d.winMan.openClaudeProject.mock.lastCall[0]).not.toHaveProperty('effort');
  });

  it.each(['low; rm', '--resume', 'LOW', 3])('terminal-prompt с effort %j - 400, окно не открыто', async (effort) => {
    const d = deps();
    const res = await claudeCommands(d)['claude-session-open']({
      action: 'terminal-prompt', cwd: '/p/site', prompt: 'hi', effort,
    });
    expect(res).toEqual({ httpStatus: 400, error: expect.stringContaining('effort') });
    expect(d.winMan.openClaudeProject).not.toHaveBeenCalled();
    expect(d.notify).toHaveBeenCalled();
  });

  it('session-new получает отметки скрытых сессий', async () => {
    const d = deps();
    const marks = { isBackground: vi.fn(), markBackground: vi.fn() };
    await claudeCommands({ ...d, marks })['claude-session-new']({ cwd: '/p' });
    expect(d.winMan.openNewSession).toHaveBeenCalledWith({ cwd: '/p' }, marks);
  });

  it('terminal-prompt без промпта или каталога — отказ вслух, а не сессия без промпта', async () => {
    const d = deps();
    const cmd = claudeCommands(d)['claude-session-open'];
    expect((await cmd({ action: 'terminal-prompt', cwd: '/p/site', name: 'x' })).httpStatus).toBe(400);
    expect((await cmd({ action: 'terminal-prompt', cwd: '/p/site', prompt: '  ' })).httpStatus).toBe(400);
    expect((await cmd({ action: 'terminal-prompt', prompt: 'hi' })).httpStatus).toBe(400);
    const long = await cmd({ action: 'terminal-prompt', cwd: '/p/site', prompt: 'x'.repeat(9000) });
    expect(long).toEqual({ httpStatus: 400, error: expect.stringContaining('8192') });
    expect(d.winMan.openClaudeProject).not.toHaveBeenCalled();
    expect(d.notify).toHaveBeenCalled();
  });

  it('terminal-new с id всё равно про каталог, а не про сессию', async () => {
    // Пикер id сюда не шлёт, но если он появится, поднимать сессию нельзя:
    // просили обратного.
    const d = deps();
    await claudeCommands(d)['claude-session-open']({
      id: 'abc', action: 'terminal-new', cwd: '/p/site', name: 'site-2',
    });
    expect(d.winMan.focusTerminalWindow).not.toHaveBeenCalled();
    expect(d.winMan.openClaudeProject).toHaveBeenCalledWith({
      cwd: '/p/site', name: 'site-2', reuseOpen: false,
    });
  });

  it('terminal-new без каталога — сообщает человеку, а не молчит', async () => {
    const d = deps();
    await claudeCommands(d)['claude-session-open']({ action: 'terminal-new', name: 'site-2' });
    expect(d.winMan.openClaudeProject).not.toHaveBeenCalled();
    expect(d.notify).toHaveBeenCalledWith(expect.stringContaining('cwd'));
  });

  it('неизвестное действие по-прежнему отклоняется вслух', async () => {
    const d = deps();
    await claudeCommands(d)['claude-session-open']({ action: 'terminal-old', cwd: '/p/site' });
    expect(d.winMan.openClaudeProject).not.toHaveBeenCalled();
    expect(d.log).toHaveBeenCalledWith(expect.stringContaining('terminal-old'), 'warn');
    // Отказ должен быть слышен не только в журнале — иначе он неотличим от
    // тишины, которую спека прямо запрещает.
    expect(d.notify).toHaveBeenCalledWith(expect.stringContaining('terminal-old'));
  });

  it('имя из тела просьбы побеждает имя каталога', async () => {
    // Без id: имя осмысленно только там, где заводится новая сессия, а
    // возобновление называет её id.
    const d = deps();
    await claudeCommands(d)['claude-session-open']({ action: 'terminal', cwd: '/p/site', name: 'мой сайт' });
    expect(d.winMan.openClaudeProject).toHaveBeenCalledWith({
      cwd: '/p/site', name: 'мой сайт',
    });
  });

  it('ни id, ни каталога — сообщает человеку, а не молчит', async () => {
    const d = deps();
    await claudeCommands(d)['claude-session-open']({ action: 'terminal' });
    expect(d.notify).toHaveBeenCalledWith(expect.stringContaining('id'));
    expect(d.winMan.openClaudeProject).not.toHaveBeenCalled();
    expect(d.winMan.resumeClaudeSession).not.toHaveBeenCalled();
    expect(d.winMan.focusTerminalWindow).not.toHaveBeenCalled();
  });

  it('пустое тело — тоже сообщает', async () => {
    const d = deps();
    await claudeCommands(d)['claude-session-open']({ action: 'terminal', cwd: '   ' });
    expect(d.notify).toHaveBeenCalledWith(expect.stringContaining('cwd'));
  });

  it('отказ открытия доходит до человека', async () => {
    const d = deps({
      winMan: {
        openClaudeProject: vi.fn().mockResolvedValue({ ok: false, reason: 'claudeWt.launchNew.command is not set in config' }),
      },
    });
    await claudeCommands(d)['claude-session-open']({ action: 'terminal', cwd: '/p/site' });
    expect(d.notify).toHaveBeenCalledWith(expect.stringContaining('launchNew'));
  });

  it('чужое действие не открывает ничего', async () => {
    const d = deps();
    await claudeCommands(d)['claude-session-open']({ ...PROJECT, action: 'cursor' });
    expect(d.winMan.openClaudeProject).not.toHaveBeenCalled();
    expect(d.log).toHaveBeenCalledWith(expect.stringContaining('cursor'), 'warn');
    expect(d.notify).toHaveBeenCalledWith(expect.stringContaining('cursor'));
  });

  it('без action ничего не делает', async () => {
    const d = deps();
    await claudeCommands(d)['claude-session-open']({ id: 'abc' });
    expect(d.winMan.focusTerminalWindow).not.toHaveBeenCalled();
    expect(d.winMan.openClaudeProject).not.toHaveBeenCalled();
  });
});

describe('claude-session-open: имя сессии вместо id', () => {
  // Клик по `- Сессия <имя>` в tasks.md: плагин tasks-mover шлёт имя из
  // /rename в поле id. Настоящий id сессии — UUID.
  const UUID = 'bbb704a8-18fb-4c93-accb-f51a223de0ad';
  const OLD = '11111111-2222-4333-8444-555555555555';
  const named = (sessions) => deps({
    winMan: {
      claudeWtSessions: vi.fn().mockReturnValue({ ok: true, sessions }),
      getWindowById: vi.fn((windowId) => (windowId === 42 ? { id: 42 } : null)),
    },
  });

  it('имя находит сессию по заголовку и поднимает её окно', async () => {
    const d = named([{ id: UUID, title: 'nginx-cve-1811', windowId: 42, open: true }]);
    const res = await claudeCommands(d)['claude-session-open']({ id: 'nginx-cve-1811', action: 'terminal' });
    expect(d.winMan.focusTerminalWindow).toHaveBeenCalledWith(42, expect.any(Function));
    expect(d.winMan.resumeClaudeSession).not.toHaveBeenCalled();
    expect(res).toEqual({ action: 'focus' });
  });

  it('закрытую сессию по имени восстанавливает под её настоящим id', async () => {
    const d = named([{ id: UUID, title: 'nginx-cve-1811', windowId: null, open: false }]);
    const res = await claudeCommands(d)['claude-session-open']({ id: 'nginx-cve-1811', action: 'terminal' });
    expect(d.winMan.restoreClaudeSessions).toHaveBeenCalledWith({ sessionIds: [UUID] });
    expect(res).toEqual({ action: 'restore' });
  });

  it('из тёзок выбирает ту, чьё окно на экране, даже если другая свежее', async () => {
    const d = named([
      { id: OLD, title: 'site', windowId: 7, open: true, lastActivity: 900 },
      { id: UUID, title: 'site', windowId: 42, open: true, lastActivity: 100 },
    ]);
    await claudeCommands(d)['claude-session-open']({ id: 'site', action: 'terminal' });
    expect(d.winMan.focusTerminalWindow).toHaveBeenCalledWith(42, expect.any(Function));
  });

  it('из закрытых тёзок берёт самую свежую по активности', async () => {
    const d = named([
      { id: OLD, title: 'site', open: false, lastActivity: 100 },
      { id: UUID, title: 'site', open: false, lastActivity: 900 },
    ]);
    await claudeCommands(d)['claude-session-open']({ id: 'site', action: 'terminal' });
    expect(d.winMan.restoreClaudeSessions).toHaveBeenCalledWith({ sessionIds: [UUID] });
  });

  it('незнакомое имя уходит в ccfzf как есть — он разрешит его сам', async () => {
    const d = named([{ id: UUID, title: 'other', open: false }]);
    const res = await claudeCommands(d)['claude-session-open']({ id: 'nginx-cve-1811', action: 'terminal' });
    expect(d.winMan.resumeClaudeSession).toHaveBeenCalledWith({ id: 'nginx-cve-1811' });
    expect(res).toEqual({ action: 'resume' });
  });

  it('имя на кириллице и с └ проходит', async () => {
    const d = named([]);
    await claudeCommands(d)['claude-session-open']({ id: '└задача_1.2', action: 'terminal' });
    expect(d.winMan.resumeClaudeSession).toHaveBeenCalledWith({ id: '└задача_1.2' });
  });

  it.each([
    ['пробел', 'a b'],
    ['кавычка', "x'; rm -rf ~"],
    ['точка с запятой — разделитель панелей WT', 'a;b'],
    ['подстановка шелла', '$(id)'],
    ['обратная кавычка', '`id`'],
    ['амперсанд', 'a&b'],
    ['слэш', '../x'],
    ['ведущий дефис — опция ccfzf', '--kiosk'],
  ])('имя с запрещённым символом (%s) отклоняется до запуска', async (_why, bad) => {
    const d = named([{ id: UUID, title: bad, open: false }]);
    const res = await claudeCommands(d)['claude-session-open']({ id: bad, action: 'terminal' });
    expect(res).toEqual({ httpStatus: 400, error: expect.stringContaining('forbidden') });
    expect(d.winMan.resumeClaudeSession).not.toHaveBeenCalled();
    expect(d.winMan.restoreClaudeSessions).not.toHaveBeenCalled();
    expect(d.winMan.focusTerminalWindow).not.toHaveBeenCalled();
    expect(d.notify).toHaveBeenCalledWith(expect.stringContaining('forbidden'));
  });

  it('слишком длинное имя отклоняется', async () => {
    const d = named([]);
    const res = await claudeCommands(d)['claude-session-open']({ id: 'a'.repeat(129), action: 'terminal' });
    expect(res.httpStatus).toBe(400);
    expect(d.winMan.resumeClaudeSession).not.toHaveBeenCalled();
  });

  it('UUID-путь прежний: ищется по id, а не по заголовку', async () => {
    // Сессия с заголовком, равным чужому UUID, не должна перехватить просьбу.
    const d = named([
      { id: OLD, title: UUID, windowId: 42, open: true },
    ]);
    const res = await claudeCommands(d)['claude-session-open']({ id: UUID, action: 'terminal' });
    expect(d.winMan.focusTerminalWindow).not.toHaveBeenCalled();
    expect(d.winMan.resumeClaudeSession).toHaveBeenCalledWith({ id: UUID });
    expect(res).toEqual({ action: 'resume' });
  });

  it('UUID из слотов поднимается по id', async () => {
    const d = named([{ id: UUID, title: 'x', windowId: 42, open: true }]);
    const res = await claudeCommands(d)['claude-session-open']({ id: UUID, action: 'terminal' });
    expect(d.winMan.focusTerminalWindow).toHaveBeenCalledWith(42, expect.any(Function));
    expect(res).toEqual({ action: 'focus' });
  });

  it('id не строкой не падает, а приводится', async () => {
    const d = named([]);
    await claudeCommands(d)['claude-session-open']({ id: 123, action: 'terminal' });
    expect(d.winMan.resumeClaudeSession).toHaveBeenCalledWith({ id: '123' });
  });
});

describe('claude-session-open: повтор, пока сессия открывается', () => {
  const UUID = 'bbb704a8-18fb-4c93-accb-f51a223de0ad';
  const closed = (extra = {}) => {
    const d = deps({
      winMan: {
        claudeWtSessions: vi.fn().mockReturnValue({
          ok: true, sessions: [{ id: UUID, title: 'nginx-cve-1811', windowId: null, open: false }],
        }),
        getWindowById: vi.fn().mockReturnValue(null),
        ...extra,
      },
    });
    let t = 1000;
    d.now = () => t;
    d.tick = (ms) => { t += ms; };
    return d;
  };

  it('два клика подряд — одно восстановление, второй отвечает pending', async () => {
    const d = closed();
    const cmd = claudeCommands(d)['claude-session-open'];
    expect(await cmd({ id: 'nginx-cve-1811', action: 'terminal' })).toEqual({ action: 'restore' });
    expect(await cmd({ id: 'nginx-cve-1811', action: 'terminal' })).toEqual({ action: 'pending' });
    expect(d.winMan.restoreClaudeSessions).toHaveBeenCalledTimes(1);
  });

  it('имя и uuid одной сессии делят защиту', async () => {
    const d = closed();
    const cmd = claudeCommands(d)['claude-session-open'];
    await cmd({ id: 'nginx-cve-1811', action: 'terminal' });
    expect(await cmd({ id: UUID, action: 'terminal' })).toEqual({ action: 'pending' });
    expect(d.winMan.restoreClaudeSessions).toHaveBeenCalledTimes(1);
  });

  it('одновременные просьбы, пока первая в полёте, — тоже одно открытие', async () => {
    let finish;
    const d = closed({
      restoreClaudeSessions: vi.fn(() => new Promise((r) => { finish = r; })),
    });
    const cmd = claudeCommands(d)['claude-session-open'];
    const first = cmd({ id: 'nginx-cve-1811', action: 'terminal' });
    await vi.waitFor(() => expect(finish).toBeDefined());
    expect(await cmd({ id: 'nginx-cve-1811', action: 'terminal' })).toEqual({ action: 'pending' });
    finish({ restored: [UUID], skipped: [] });
    expect(await first).toEqual({ action: 'restore' });
    expect(d.winMan.restoreClaudeSessions).toHaveBeenCalledTimes(1);
  });

  it('через 10 с открывает снова', async () => {
    const d = closed();
    const cmd = claudeCommands(d)['claude-session-open'];
    await cmd({ id: 'nginx-cve-1811', action: 'terminal' });
    d.tick(10_001);
    expect(await cmd({ id: 'nginx-cve-1811', action: 'terminal' })).toEqual({ action: 'restore' });
    expect(d.winMan.restoreClaudeSessions).toHaveBeenCalledTimes(2);
  });

  it('неудавшееся открытие защиту не держит', async () => {
    const d = closed({
      restoreClaudeSessions: vi.fn().mockResolvedValue({ restored: [], skipped: [UUID] }),
    });
    const cmd = claudeCommands(d)['claude-session-open'];
    expect((await cmd({ id: UUID, action: 'terminal' })).httpStatus).toBe(500);
    expect((await cmd({ id: UUID, action: 'terminal' })).httpStatus).toBe(500);
    expect(d.winMan.restoreClaudeSessions).toHaveBeenCalledTimes(2);
  });

  it('resume незнакомого имени защищён тем же образом', async () => {
    const d = closed();
    const cmd = claudeCommands(d)['claude-session-open'];
    expect(await cmd({ id: 'unknown-name', action: 'terminal' })).toEqual({ action: 'resume' });
    expect(await cmd({ id: 'unknown-name', action: 'terminal' })).toEqual({ action: 'pending' });
    expect(d.winMan.resumeClaudeSession).toHaveBeenCalledTimes(1);
  });

  it('подъём открытого окна защитой не ограничен', async () => {
    const d = deps();
    const cmd = claudeCommands(d)['claude-session-open'];
    await cmd({ id: 'abc', action: 'terminal' });
    expect(await cmd({ id: 'abc', action: 'terminal' })).toEqual({ action: 'focus' });
    expect(d.winMan.focusTerminalWindow).toHaveBeenCalledTimes(2);
  });
});

describe('claude-session-open: ответ для http', () => {
  it('неудавшееся восстановление — 500', async () => {
    const d = deps({
      winMan: {
        getWindowById: vi.fn().mockReturnValue(null),
        restoreClaudeSessions: vi.fn().mockResolvedValue({ restored: [], skipped: ['abc'] }),
      },
    });
    const res = await claudeCommands(d)['claude-session-open']({ id: 'abc', action: 'terminal' });
    expect(res).toEqual({ httpStatus: 500, error: expect.stringContaining('abc') });
  });

  it('отказ resume — 500 с причиной', async () => {
    const d = deps({
      winMan: { resumeClaudeSession: vi.fn().mockResolvedValue({ ok: false, reason: 'no terminal' }) },
    });
    const res = await claudeCommands(d)['claude-session-open']({ id: 'zzz', action: 'terminal' });
    expect(res).toEqual({ httpStatus: 500, error: 'no terminal' });
  });

  it('исключение resume — 500', async () => {
    const d = deps({ winMan: { resumeClaudeSession: vi.fn().mockRejectedValue(new Error('wt.exe not found')) } });
    const res = await claudeCommands(d)['claude-session-open']({ id: 'zzz', action: 'terminal' });
    expect(res).toEqual({ httpStatus: 500, error: 'wt.exe not found' });
  });

  it('незнакомое действие и пустая просьба — 400', async () => {
    const d = deps();
    const cmd = claudeCommands(d)['claude-session-open'];
    expect((await cmd({ action: 'pr', id: 'abc' })).httpStatus).toBe(400);
    expect((await cmd({ action: 'terminal' })).httpStatus).toBe(400);
    expect((await cmd({ action: 'terminal-new' })).httpStatus).toBe(400);
  });

  it('открытие проекта по каталогу отвечает действием', async () => {
    const d = deps();
    const res = await claudeCommands(d)['claude-session-open']({ action: 'terminal', cwd: '/p/site' });
    expect(res).toEqual({ action: 'focus' });
  });

  it('id сессии в ответ не попадает', async () => {
    const d = deps();
    const res = await claudeCommands(d)['claude-session-open']({ id: 'zzz', action: 'terminal' });
    expect(JSON.stringify(res)).not.toContain('sessionId');
  });
});

describe('claude-session-open: имя терминала', () => {
  it('terminal из просьбы доезжает до openClaudeProject', async () => {
    const d = deps({ winMan: { claudeWtSessions: vi.fn().mockReturnValue({ ok: true, sessions: [] }) } });
    await claudeCommands(d)['claude-session-open']({
      action: 'terminal', cwd: 'D:\\p\\site', terminal: 'wezterm',
    });
    expect(d.winMan.openClaudeProject).toHaveBeenCalledWith(
      expect.objectContaining({ cwd: 'D:\\p\\site', terminal: 'wezterm' }),
    );
  });

  it('без поля terminal ключа в просьбе нет вовсе', async () => {
    const d = deps({ winMan: { claudeWtSessions: vi.fn().mockReturnValue({ ok: true, sessions: [] }) } });
    await claudeCommands(d)['claude-session-open']({ action: 'terminal', cwd: 'D:\\p\\site' });
    const [opts] = d.winMan.openClaudeProject.mock.calls[0];
    expect('terminal' in opts).toBe(false);
  });

  it('terminal доезжает и до восстановления мёртвой сессии — та же живая дорога Enter\'а', async () => {
    // Сессия трекеру известна, окна у неё нет — chooseAction отдаёт restore, и
    // без проброса дальше человек, выбравший WezTerm, получил бы wt молча.
    const d = deps({ winMan: { getWindowById: vi.fn().mockReturnValue(null) } });
    await claudeCommands(d)['claude-session-open']({
      id: 'abc', action: 'terminal', terminal: 'wezterm',
    });
    expect(d.winMan.restoreClaudeSessions).toHaveBeenCalledWith({ sessionIds: ['abc'], terminal: 'wezterm' });
  });

  it('terminal доезжает и до возобновления сессии без слота', async () => {
    const d = deps();
    await claudeCommands(d)['claude-session-open']({
      id: 'zzz', action: 'terminal', cwd: 'D:\\p\\site', terminal: 'wezterm',
    });
    expect(d.winMan.resumeClaudeSession).toHaveBeenCalledWith({
      id: 'zzz', cwd: 'D:\\p\\site', terminal: 'wezterm',
    });
  });

  it('без terminal восстановление зовётся как раньше — дефолт машины решает менеджер', async () => {
    const d = deps({ winMan: { getWindowById: vi.fn().mockReturnValue(null) } });
    await claudeCommands(d)['claude-session-open']({ id: 'abc', action: 'terminal' });
    expect(d.winMan.restoreClaudeSessions).toHaveBeenCalledWith({ sessionIds: ['abc'] });
  });
});

describe('claude-place', () => {
  it('передаёт раскладку и список из объекта', async () => {
    const d = deps();
    await claudeCommands(d)['claude-place']({ mode: 'tile', ids: ['a', 'b'] });
    expect(d.winMan.arrangeClaudeWindows).toHaveBeenCalledWith(
      expect.objectContaining({ mode: 'tile', ids: ['a', 'b'] }),
    );
  });

  // Так шлёт панель openHASP: голое слово в теле топика.
  it('принимает сырую строку', async () => {
    const d = deps();
    await claudeCommands(d)['claude-place']('cascade');
    expect(d.winMan.arrangeClaudeWindows).toHaveBeenCalledWith(
      expect.objectContaining({ mode: 'cascade', ids: [] }),
    );
  });

  // Пикер шлёт группы «head + дети» и подсвеченную строку.
  it('group доезжает с groups и selected', async () => {
    const d = deps();
    await claudeCommands(d)['claude-place']({ mode: 'group', groups: [['h', 'c']], selected: 'c' });
    expect(d.winMan.arrangeClaudeWindows).toHaveBeenCalledWith(
      expect.objectContaining({ mode: 'group', groups: [['h', 'c']], selected: 'c' }),
    );
  });

  it('незнакомая раскладка — жалоба в журнал и ни одного движения', async () => {
    const d = deps();
    await claudeCommands(d)['claude-place']('mosaic');
    expect(d.winMan.arrangeClaudeWindows).not.toHaveBeenCalled();
    expect(d.log).toHaveBeenCalledWith(expect.stringContaining('mosaic'), 'warn');
  });

  it('отказ раскладки доходит до человека', async () => {
    const d = deps({
      winMan: { arrangeClaudeWindows: vi.fn().mockResolvedValue({ ok: false, reason: 'открытых сессий claude нет' }) },
    });
    await claudeCommands(d)['claude-place']('tile');
    expect(d.notify).toHaveBeenCalledWith(expect.stringContaining('открытых сессий claude нет'));
  });

  it('исключение не роняет обработчик', async () => {
    const d = deps({
      winMan: { arrangeClaudeWindows: vi.fn().mockRejectedValue(new Error('boom')) },
    });
    await claudeCommands(d)['claude-place']('tile');
    expect(d.log).toHaveBeenCalledWith(expect.stringContaining('boom'), 'error');
    expect(d.notify).toHaveBeenCalled();
  });

  // Ответ читает CLI claude-wt агента (window layout); пикер тело 2xx не читает.
  it('place group отдаёт placed', async () => {
    const d = deps();
    const res = await claudeCommands(d)['claude-place']({ mode: 'group', groups: [['h', 'c']], selected: 'h' });
    expect(res).toEqual({ ok: true, placed: 2 });
  });

  it('place с отказом раскладки — ok:false и reason', async () => {
    const d = deps({
      winMan: { arrangeClaudeWindows: vi.fn().mockResolvedValue({ ok: false, reason: 'открытых сессий claude нет' }) },
    });
    expect(await claudeCommands(d)['claude-place']('tile')).toEqual({ ok: false, reason: 'открытых сессий claude нет' });
  });

  it('place с отказом без причины — всё равно ok:false с текстом', async () => {
    const d = deps({ winMan: { arrangeClaudeWindows: vi.fn().mockResolvedValue(undefined) } });
    expect(await claudeCommands(d)['claude-place']('tile')).toEqual({ ok: false, reason: 'не удалось разложить' });
  });

  it('place с неразобранным телом — bad payload', async () => {
    const d = deps();
    expect(await claudeCommands(d)['claude-place']('mosaic')).toEqual({ ok: false, reason: 'bad payload' });
  });

  it('place с исключением — ok:false и текст исключения', async () => {
    const d = deps({ winMan: { arrangeClaudeWindows: vi.fn().mockRejectedValue(new Error('boom')) } });
    expect(await claudeCommands(d)['claude-place']('tile')).toEqual({ ok: false, reason: 'boom' });
  });

  it('zone доезжает с id и зоной, ответ несёт zone', async () => {
    const d = deps({ winMan: { arrangeClaudeWindows: vi.fn().mockResolvedValue({ ok: true, placed: 1, zone: '3:1' }) } });
    const res = await claudeCommands(d)['claude-place']({ mode: 'zone', id: 's1', zone: { monitor: 3, position: 1 } });
    expect(d.winMan.arrangeClaudeWindows).toHaveBeenCalledWith(
      expect.objectContaining({ mode: 'zone', id: 's1', zone: { monitor: 3, position: 1 } }),
    );
    expect(res).toEqual({ ok: true, placed: 1, zone: '3:1' });
  });

  // Перенос просит агент и читает ответ сам — человека его отказы не будят.
  it('отказ zone — в журнал и в ответ, без уведомления', async () => {
    const d = deps({ winMan: { arrangeClaudeWindows: vi.fn().mockResolvedValue({ ok: false, reason: 'no window' }) } });
    expect(await claudeCommands(d)['claude-place']({ mode: 'zone', id: 's1', zone: { monitor: 3, position: 1 } }))
      .toEqual({ ok: false, reason: 'no window' });
    expect(d.notify).not.toHaveBeenCalled();
    expect(d.log).toHaveBeenCalledWith(expect.stringContaining('no window'), 'warn');
  });

  it('placed без числа от раскладки — 0, а не undefined', async () => {
    const d = deps({ winMan: { arrangeClaudeWindows: vi.fn().mockResolvedValue({ ok: true }) } });
    expect(await claudeCommands(d)['claude-place']('tile')).toEqual({ ok: true, placed: 0 });
  });
});

describe('claude-session-new', () => {
  const BODY = { cwd: '/vault', name: 'task-a', promptFile: '/tmp/a.md' };

  it('возвращает id и имя — их ждёт http-ответ', async () => {
    const d = deps();
    const res = await claudeCommands(d)['claude-session-new'](BODY);
    expect(d.winMan.openNewSession).toHaveBeenCalledWith(BODY);
    expect(res).toEqual({ action: 'spawn', sessionId: 'u-1', name: 'task-a' });
    expect(d.log).toHaveBeenCalledWith('claude-wt session-new task-a: spawn u-1');
  });

  it('отказ уходит кодом и текстом, а не голым return', async () => {
    const d = deps({ winMan: { openNewSession: vi.fn().mockResolvedValue({ ok: false, status: 403, reason: 'cwd /etc is not in claudeWt.projects' }) } });
    const res = await claudeCommands(d)['claude-session-new']({ ...BODY, cwd: '/etc' });
    expect(res).toEqual({ httpStatus: 403, error: 'cwd /etc is not in claudeWt.projects' });
    expect(d.log).toHaveBeenCalledWith('claude-wt session-new: cwd /etc is not in claudeWt.projects', 'warn');
  });

  it('отказ без кода — 500', async () => {
    const d = deps({ winMan: { openNewSession: vi.fn().mockRejectedValue(new Error('boom')) } });
    const res = await claudeCommands(d)['claude-session-new'](BODY);
    expect(res).toEqual({ httpStatus: 500, error: 'boom' });
  });
});

describe('claude-terminal', () => {
  it('отвечает терминалом живого конфига, читая его на каждый запрос', async () => {
    let cfg = { terminal: 'wezterm' };
    const d = deps({ winMan: { getClaudeWtConfig: vi.fn(() => cfg) } });
    const cmd = claudeCommands(d)['claude-terminal'];
    expect(await cmd({})).toEqual({ name: 'wezterm', command: 'wezterm-gui.exe', args: ['start', '--'] });
    cfg = { terminal: 'wt' };
    expect(await cmd({})).toEqual({ name: 'wt', command: 'wt.exe', args: ['-w', '-1'] });
  });
});

describe('session-open terminal-agent-prompt', () => {
  const prompt = `fix "it"; $HOME\n- ёж\n\n$create-task`;
  const body = { action: 'terminal-agent-prompt', cwd: '/p/site', name: 'fix-login', prompt, agent: 'codex' };
  const promptB64 = Buffer.from(prompt, 'utf8').toString('base64');
  const send = (d, extra) => claudeCommands(d)['claude-session-open']({ ...body, ...extra });

  it('отдаёт новому codex имя и промпт base64-ом, Claude не трогает', async () => {
    const d = deps();
    expect(await send(d)).toEqual({ action: 'codex-new' });
    expect(d.winMan.openAgentInDir).toHaveBeenCalledWith('codex', { cwd: '/p/site', name: 'fix-login', promptB64 });
    expect(d.winMan.openClaudeProject).not.toHaveBeenCalled();
  });

  it.each(['codex', 'agy'])('скрытый %s только при true', async agent => {
    const markBackground = vi.fn();
    const d = { ...deps(), marks: { markBackground } };
    for (const background of [false, 'true', true]) {
      await send(d, { agent, background });
      expect(d.winMan.openAgentInDir.mock.lastCall[1]).toEqual({
        cwd: body.cwd, name: body.name, promptB64, ...(background === true && { background, markBackground }),
      });
    }
  });

  it('agy с курсором, noAutoplace и терминалом; model и effort не читаются', async () => {
    const d = deps();
    const res = await send(d, {
      agent: 'agy', cursor: { x: 5, y: -7 }, noAutoplace: true, terminal: 'wezterm',
      model: 'opus', effort: 'low', background: false,
    });
    expect(res).toEqual({ action: 'agy-new' });
    expect(d.winMan.openAgentInDir).toHaveBeenCalledWith('agy', {
      cwd: '/p/site', name: 'fix-login', promptB64, terminal: 'wezterm',
      cursor: { x: 5, y: -7, noAutoplace: true },
    });
  });

  it('без имени: по тексту задачи (nameText), а не вышло - по каталогу', async () => {
    const d = deps();
    d.winMan.suggestSessionName = vi.fn().mockResolvedValue('krisp-check-head');
    await send(d, { name: undefined, nameText: ' X ', nameHead: true });
    expect(d.winMan.suggestSessionName).toHaveBeenCalledWith('X', true);
    expect(d.winMan.openAgentInDir.mock.lastCall[1]).toMatchObject({ name: 'krisp-check-head' });
    d.winMan.suggestSessionName = vi.fn().mockResolvedValue('');
    await send(d, { name: '', nameText: 'X', cwd: '/p/other' });
    expect(d.winMan.openAgentInDir.mock.lastCall[1]).toMatchObject({ name: 'other' });
  });

  it.each([
    [{ cwd: '' }, /cwd/],
    [{ cwd: 'C:\\x' }, /абсолютным/],
    [{ prompt: '  ' }, /prompt/],
    [{ prompt: 'x'.repeat(9000) }, /8192/],
    [{ agent: undefined }, /codex, agy/],
    [{ agent: 'claude' }, /codex, agy/],
    [{ agent: 'constructor' }, /codex, agy/],
    [{ name: 'a;b' }, /forbidden/],
    [{ name: '-x' }, /forbidden/],
    [{ name: 'a"b' }, /forbidden/],
    [{ name: '$(x)' }, /forbidden/],
    [{ name: '`x`' }, /forbidden/],
    [{ name: '', cwd: '/p/My Project' }, /forbidden/],
  ])('кривая просьба №%# - 400, окно не открыто', async (extra, reason) => {
    const d = deps();
    const res = await send(d, extra);
    expect(res).toEqual({ httpStatus: 400, error: expect.stringMatching(reason) });
    expect(d.winMan.openAgentInDir).not.toHaveBeenCalled();
    expect(d.notify).toHaveBeenCalled();
  });

  it('посчитанное по задаче имя проходит тот же белый список', async () => {
    const d = deps();
    d.winMan.suggestSessionName = vi.fn().mockResolvedValue('two words');
    expect((await send(d, { name: '', nameText: 'X' })).httpStatus).toBe(400);
    expect(d.winMan.openAgentInDir).not.toHaveBeenCalled();
  });

  it('открыть не вышло - 500 с причиной и уведомление', async () => {
    const d = deps({ winMan: { openAgentInDir: vi.fn().mockResolvedValue({ ok: false, reason: 'no launch' }) } });
    expect(await send(d)).toEqual({ httpStatus: 500, error: 'no launch' });
    expect(d.notify).toHaveBeenCalled();
  });
});

describe('claude-codex-new', () => {
  it('открывает codex в каталоге из тела', async () => {
    const d = deps();
    const res = await claudeCommands(d)['claude-codex-new']({ cwd: '/home/popstas/projects/js/ccfzf-picker' });
    expect(res).toEqual({ action: 'codex-new' });
    expect(d.winMan.openAgentInDir).toHaveBeenCalledWith('codex', { cwd: '/home/popstas/projects/js/ccfzf-picker' });
    // Ни одна дорога Claude не тронута.
    expect(d.winMan.openClaudeProject).not.toHaveBeenCalled();
    expect(d.winMan.resumeClaudeSession).not.toHaveBeenCalled();
    expect(d.winMan.restoreClaudeSessions).not.toHaveBeenCalled();
  });

  it('принимает тело JSON-строкой (MQTT) и размещение ключами верхнего уровня', async () => {
    const d = deps();
    await claudeCommands(d)['claude-codex-new'](JSON.stringify({ cwd: ' /p/x ', cursor: { x: -100, y: 5 }, noAutoplace: true }));
    expect(d.winMan.openAgentInDir).toHaveBeenCalledWith('codex', { cwd: '/p/x', cursor: { x: -100, y: 5, noAutoplace: true } });
  });

  it('кривая точка курсора не доезжает', async () => {
    const d = deps();
    await claudeCommands(d)['claude-codex-new']({ cwd: '/p/x', cursor: { x: 'a', y: 1 }, noAutoplace: true });
    expect(d.winMan.openAgentInDir).toHaveBeenCalledWith('codex', { cwd: '/p/x' });
  });

  it.each([[{}], [{ cwd: 'C:\\x' }], [{ cwd: '/p;calc' }], ['']])('кривое тело %j — 400, в журнал и человеку, без запуска', async (body) => {
    const d = deps();
    const res = await claudeCommands(d)['claude-codex-new'](body);
    expect(res.httpStatus).toBe(400);
    expect(d.notify).toHaveBeenCalled();
    expect(d.winMan.openAgentInDir).not.toHaveBeenCalled();
  });

  it('отказ менеджера — 500 с причиной', async () => {
    const d = deps({ winMan: { openAgentInDir: vi.fn().mockResolvedValue({ ok: false, reason: 'no launch' }) } });
    expect(await claudeCommands(d)['claude-codex-new']({ cwd: '/p/x' })).toEqual({ httpStatus: 500, error: 'no launch' });
  });

  it('повтор той же просьбы сразу второе окно не открывает', async () => {
    const d = deps();
    const cmds = claudeCommands(d);
    await cmds['claude-codex-new']({ cwd: '/p/x' });
    expect(await cmds['claude-codex-new']({ cwd: '/p/x' })).toEqual({ action: 'pending' });
    await cmds['claude-codex-new']({ cwd: '/p/y' });
    expect(d.winMan.openAgentInDir).toHaveBeenCalledTimes(2);
  });

  it('claude-session-open с теми же полями — прежняя дорога Claude, codex не открывается', async () => {
    const d = deps();
    const cmds = claudeCommands(d);
    await cmds['claude-session-open']({ action: 'terminal', cwd: '/p/x' });
    expect(d.winMan.openClaudeProject).toHaveBeenCalledWith({ cwd: '/p/x', name: 'x' });
    await cmds['claude-session-open']({ id: 'zzz', action: 'terminal', cwd: '/p/x' });
    expect(d.winMan.resumeClaudeSession).toHaveBeenCalledWith({ id: 'zzz', cwd: '/p/x' });
    expect(d.winMan.openAgentInDir).not.toHaveBeenCalled();
  });
});

describe('claude-agy-new', () => {
  it('открывает agy в каталоге из тела', async () => {
    const d = deps();
    const res = await claudeCommands(d)['claude-agy-new']({ cwd: '/home/popstas/projects/js/ccfzf-picker' });
    expect(res).toEqual({ action: 'agy-new' });
    expect(d.winMan.openAgentInDir).toHaveBeenCalledWith('agy', { cwd: '/home/popstas/projects/js/ccfzf-picker' });
    expect(d.winMan.openClaudeProject).not.toHaveBeenCalled();
    expect(d.winMan.openAgentInDir).not.toHaveBeenCalledWith('codex', expect.anything());
  });

  it('принимает тело JSON-строкой (MQTT) и размещение ключами верхнего уровня', async () => {
    const d = deps();
    await claudeCommands(d)['claude-agy-new'](JSON.stringify({ cwd: ' /p/x ', cursor: { x: -100, y: 5 }, noAutoplace: true }));
    expect(d.winMan.openAgentInDir).toHaveBeenCalledWith('agy', { cwd: '/p/x', cursor: { x: -100, y: 5, noAutoplace: true } });
  });

  it.each([[{}], [{ cwd: 'C:\\x' }], [{ cwd: '/p;calc' }], ['']])('кривое тело %j — 400, без запуска', async (body) => {
    const d = deps();
    const res = await claudeCommands(d)['claude-agy-new'](body);
    expect(res.httpStatus).toBe(400);
    expect(d.notify).toHaveBeenCalled();
    expect(d.winMan.openAgentInDir).not.toHaveBeenCalled();
  });

  it('отказ менеджера — 500 с причиной', async () => {
    const d = deps({ winMan: { openAgentInDir: vi.fn().mockResolvedValue({ ok: false, reason: 'no launch' }) } });
    expect(await claudeCommands(d)['claude-agy-new']({ cwd: '/p/x' })).toEqual({ httpStatus: 500, error: 'no launch' });
  });

  it('повтор той же просьбы сразу второе окно не открывает', async () => {
    const d = deps();
    const cmds = claudeCommands(d);
    await cmds['claude-agy-new']({ cwd: '/p/x' });
    expect(await cmds['claude-agy-new']({ cwd: '/p/x' })).toEqual({ action: 'pending' });
    await cmds['claude-agy-new']({ cwd: '/p/y' });
    expect(d.winMan.openAgentInDir).toHaveBeenCalledTimes(2);
  });
});

describe('claude-session-open с reopen: true', () => {
  const LOST = { cwd: '/p/demo', title: 'demo', vendor: '', live: true, lost: true };
  const BOUNDS = { x: 10, y: 20, width: 800, height: 600 };
  function setup({ row = LOST, closed = { closed: true, bounds: BOUNDS }, winMan = {}, ...over } = {}) {
    const order = [];
    const d = deps({
      winMan: {
        claudeWtDumpSession: vi.fn(() => row),
        closeDeadWindow: vi.fn(async () => { order.push('close'); return closed; }),
        resumeClaudeSession: vi.fn(async () => { order.push('resume'); return { ok: true, action: 'resume' }; }),
        ...winMan,
      },
      ...over,
    });
    const cmds = claudeCommands(d);
    const open = (extra = {}) => cmds['claude-session-open']({ id: 'abc', action: 'terminal', reopen: true, ...extra });
    return { d, order, open };
  }

  it('lost: мёртвое окно закрывается, сессия поднимается на его место', async () => {
    const t = setup();
    expect(await t.open({ cwd: '/elsewhere' })).toEqual({ action: 'resume' });
    expect(t.d.winMan.claudeWtDumpSession).toHaveBeenCalledWith('abc', { fresh: true });
    expect(t.d.winMan.closeDeadWindow).toHaveBeenCalledWith({ id: 'abc', title: 'demo' });
    expect(t.d.winMan.resumeClaudeSession).toHaveBeenCalledWith({ id: 'abc', cwd: '/p/demo', bounds: BOUNDS });
    expect(t.order).toEqual(['close', 'resume']);
    expect(t.d.winMan.focusTerminalWindow).not.toHaveBeenCalled();
  });

  // У codex и agy мёртвая строка приходит с live: false (у Claude — true).
  it.each(['codex', 'agy'])('%s: lost при live: false — то же закрытие и подъём', async (vendor) => {
    const t = setup({ row: { ...LOST, vendor, live: false } });
    expect(await t.open()).toEqual({ action: 'resume' });
    expect(t.order).toEqual(['close', 'resume']);
  });

  it('lost, окно не закрылось: поднимается рядом, причина в журнале', async () => {
    const t = setup({ closed: { closed: false, reason: 'live ssh inside' } });
    expect(await t.open()).toEqual({ action: 'resume' });
    expect(t.d.winMan.resumeClaudeSession).toHaveBeenCalledWith({ id: 'abc', cwd: '/p/demo' });
    expect(t.d.log).toHaveBeenCalledWith(expect.stringContaining('live ssh inside'), 'warn');
  });

  it('местную сессию не поднять — и окно её не трогается', async () => {
    const t = setup({ row: { ...LOST, cwd: 'C:\\work\\demo' } });
    await t.open();
    expect(t.d.winMan.closeDeadWindow).not.toHaveBeenCalled();
  });

  it('не lost и жива: 409, ничего не закрывается и не открывается', async () => {
    const t = setup({ row: { ...LOST, lost: undefined } });
    expect(await t.open()).toEqual({ httpStatus: 409, error: 'session-open: session is running' });
    expect(t.d.winMan.closeDeadWindow).not.toHaveBeenCalled();
    expect(t.d.winMan.resumeClaudeSession).not.toHaveBeenCalled();
    expect(t.d.winMan.focusTerminalWindow).not.toHaveBeenCalled();
  });

  it.each([
    ['не жива', { cwd: '/p/demo', title: 'demo', vendor: '', live: false }],
    ['дамп о ней не знает', null],
  ])('%s: обычное открытие', async (_name, row) => {
    const t = setup({ row });
    expect(await t.open()).toEqual({ action: 'focus' });
    expect(t.d.winMan.focusTerminalWindow).toHaveBeenCalledWith(42, expect.any(Function));
    expect(t.d.winMan.closeDeadWindow).not.toHaveBeenCalled();
  });

  it('не жива и слота нет: обычный resume', async () => {
    const t = setup({ row: { live: false }, winMan: { claudeWtSessions: vi.fn().mockReturnValue({ ok: true, sessions: [] }) } });
    expect(await t.open()).toEqual({ action: 'resume' });
    expect(t.d.winMan.resumeClaudeSession).toHaveBeenCalledWith({ id: 'abc' });
  });

  it('повтор в OPEN_GUARD_MS второе окно не открывает и ничего не закрывает', async () => {
    const t = setup();
    await t.open();
    expect(await t.open()).toEqual({ action: 'pending' });
    expect(t.order).toEqual(['close', 'resume']);
  });

  it('без reopen — прежнее поведение: поднимается старое окно', async () => {
    const t = setup();
    expect(await t.open({ reopen: 'true' })).toEqual({ action: 'focus' });
    expect(t.d.winMan.closeDeadWindow).not.toHaveBeenCalled();
    expect(t.d.winMan.claudeWtDumpSession).not.toHaveBeenCalled();
  });
});

describe('claude-session-close-window', () => {
  const LOST = { cwd: '/p/demo', title: 'demo', vendor: '', live: true, lost: true };
  const SLOT = { id: 'abc', windowId: 42, open: true, title: 'из слота' };
  function setup({ row = LOST, closed = { closed: true }, winMan = {}, ...over } = {}) {
    const d = deps({
      winMan: {
        claudeWtDumpSession: vi.fn(() => row),
        closeDeadWindow: vi.fn(async () => closed),
        claudeWtSessions: vi.fn().mockReturnValue({ ok: true, sessions: [SLOT] }),
        ...winMan,
      },
      ...over,
    });
    const cmds = claudeCommands(d);
    const close = (payload = { id: 'abc' }) => cmds['claude-session-close-window'](payload);
    return { d, cmds, close };
  }
  const refusal = (status, reason) => ({ httpStatus: status, error: `close-window: ${reason}` });

  it('lost: окно закрывается, сессия не поднимается', async () => {
    const t = setup();
    expect(await t.close()).toEqual({ action: 'closed' });
    expect(t.d.winMan.claudeWtDumpSession).toHaveBeenCalledWith('abc', { fresh: true });
    expect(t.d.winMan.closeDeadWindow).toHaveBeenCalledWith({ id: 'abc', title: 'demo' });
    expect(t.d.winMan.resumeClaudeSession).not.toHaveBeenCalled();
    expect(t.d.notify).not.toHaveBeenCalled();
  });

  it('пустой транскрипт: заголовка в дампе нет — имя окна берётся из слота', async () => {
    const t = setup({ row: { ...LOST, title: '' } });
    expect(await t.close()).toEqual({ action: 'closed' });
    expect(t.d.winMan.closeDeadWindow).toHaveBeenCalledWith({ id: 'abc', title: 'из слота' });
  });

  it.each([
    ['не lost', { ...LOST, lost: undefined }],
    ['дамп о ней не знает', null],
  ])('%s: 409, окно не трогается', async (_name, row) => {
    const t = setup({ row });
    expect(await t.close()).toEqual(refusal(409, 'session is not lost'));
    expect(t.d.winMan.closeDeadWindow).not.toHaveBeenCalled();
    expect(t.d.notify).toHaveBeenCalledWith('claude-wt: close-window: session is not lost');
    expect(t.d.log).toHaveBeenCalledWith('claude-wt close-window: session is not lost', 'warn');
  });

  it.each([
    ['каталог дампа', { cwd: 'C:\\work\\demo' }, {}],
    ['каталог слота при пустом в дампе', { cwd: '' }, { cwd: 'C:\\work\\demo' }],
  ])('местная сессия (%s): 409, окно не трогается', async (_name, rowOver, slotOver) => {
    const t = setup({
      row: { ...LOST, ...rowOver },
      winMan: { claudeWtSessions: vi.fn().mockReturnValue({ ok: true, sessions: [{ ...SLOT, ...slotOver }] }) },
    });
    expect(await t.close()).toEqual(refusal(409, 'local session'));
    expect(t.d.winMan.closeDeadWindow).not.toHaveBeenCalled();
  });

  it('окно не закрылось: 500 с причиной', async () => {
    const t = setup({ closed: { closed: false, reason: 'live ssh inside' } });
    expect(await t.close()).toEqual(refusal(500, 'live ssh inside'));
    expect(t.d.winMan.resumeClaudeSession).not.toHaveBeenCalled();
  });

  it('чтение дампа бросило: 500, защита снята', async () => {
    const dump = vi.fn().mockImplementationOnce(() => { throw new Error('EBUSY'); }).mockReturnValue(LOST);
    const t = setup({ winMan: { claudeWtDumpSession: dump } });
    expect(await t.close()).toEqual(refusal(500, 'EBUSY'));
    expect(await t.close()).toEqual({ action: 'closed' });
  });

  it.each([[{}], [{ id: '  ' }], [''], [{ id: 5 }]])('без id (%j): 400', async (payload) => {
    const t = setup();
    expect(await t.close(payload)).toEqual(refusal(400, 'no id'));
    expect(t.d.winMan.claudeWtDumpSession).not.toHaveBeenCalled();
  });

  it('пока сессия открывается — 409, окно не трогается', async () => {
    const t = setup();
    await t.cmds['claude-session-open']({ id: 'abc', action: 'terminal', reopen: true });
    t.d.winMan.closeDeadWindow.mockClear();
    expect(await t.close()).toEqual(refusal(409, 'session is opening'));
    expect(t.d.winMan.closeDeadWindow).not.toHaveBeenCalled();
  });

  it('во время закрытия открытие ждёт, а сразу после — работает', async () => {
    let finish;
    const closeDeadWindow = vi.fn(() => new Promise((resolve) => { finish = resolve; }));
    const t = setup({ winMan: { closeDeadWindow } });
    const closing = t.close();
    const open = () => t.cmds['claude-session-open']({ id: 'abc', action: 'terminal', reopen: true });
    expect(await open()).toEqual({ action: 'pending' });
    finish({ closed: true });
    expect(await closing).toEqual({ action: 'closed' });
    closeDeadWindow.mockResolvedValue({ closed: true });
    expect(await open()).toEqual({ action: 'resume' });
  });

  it('во время закрытия обычный Enter не поднимает окно, которое сейчас закроют', async () => {
    let finish;
    const closeDeadWindow = vi.fn(() => new Promise((resolve) => { finish = resolve; }));
    const focusTerminalWindow = vi.fn().mockResolvedValue(true);
    const t = setup({ winMan: { closeDeadWindow, focusTerminalWindow, getWindowById: () => ({}) } });
    const closing = t.close();
    const open = () => t.cmds['claude-session-open']({ id: 'abc', action: 'terminal' });
    expect(await open()).toEqual({ action: 'pending' });
    expect(focusTerminalWindow).not.toHaveBeenCalled();
    finish({ closed: false, reason: 'live ssh inside' });
    await closing;
    expect(await open()).toEqual({ action: 'focus' });
  });
});
