import { describe, it, expect, vi } from 'vitest';

// Настоящие окна не нужны: всё, что их читает и завершает процессы, подменяется.
vi.mock('../windows.js', () => ({ getWindows: vi.fn(() => []) }));
vi.mock('./index.js', () => ({ isTerminalWindow: vi.fn(() => true) }));

const { closeDeadWindow, listProcesses, killTree } = await import('./dead-window.js');

const WEZ = 'C:\\Program Files\\WezTerm\\wezterm-gui.exe';
const WT = 'C:\\Program Files\\WindowsApps\\WindowsTerminal.exe';
const BOUNDS = { x: -1200, y: 40, width: 1200, height: 900 };

const win = (id, over = {}) => {
  const w = { id, processId: 100, path: WEZ, title: '✳ demo', bounds: BOUNDS, ...over };
  return { ...w, getTitle: () => w.title, getBounds: () => w.bounds };
};
const proc = (pid, ppid, name, cmd = '') => ({ pid, ppid, name, cmd });
const GUI = proc(100, 1, 'wezterm-gui.exe');
const CONPTY = proc(101, 100, 'OpenConsole.exe');
const WRAPPER = proc(102, 100, 'ssh-reconnect.exe');

/** Мир: окна, список процессов; `taskkill` убирает окна своего pid. */
function run({ windows = [win(1)], procs = [GUI, CONPTY], title = 'demo', ...deps } = {}) {
  const world = { windows, time: 0 };
  const kill = vi.fn(async (pid) => { world.windows = world.windows.filter((w) => w.processId !== pid); });
  const list = vi.fn(async () => procs);
  const result = closeDeadWindow({ id: 'abc', title }, {
    listWindows: () => world.windows,
    listProcesses: list,
    killTree: kill,
    now: () => world.time,
    wait: async (ms) => { world.time += ms; },
    ...deps,
  });
  return { result, kill, list, world };
}

describe('closeDeadWindow: мёртвое окно закрывается', () => {
  it.each([
    ['голый ssh вышел, в окне один OpenConsole', [GUI, CONPTY]],
    ['обёртка ждёт Enter, ssh нет', [GUI, CONPTY, WRAPPER]],
    ['обёртка на node без exe', [GUI, CONPTY, proc(102, 100, 'node.exe', '"node.exe" C:\\w11m\\src\\claude-wt\\ssh-reconnect.js --retry e30= -- ssh x')]],
    ['обёртка на node из каталога с пробелом', [GUI, CONPTY, proc(102, 100, 'node.exe', '"C:\\Program Files\\nodejs\\node.exe" "C:\\my w11m\\src\\claude-wt\\ssh-reconnect.js" --retry e30= -- ssh x')]],
    ['чужой ssh вне дерева окна не в счёт', [GUI, CONPTY, proc(500, 1, 'ssh.exe')]],
  ])('%s', async (_name, procs) => {
    const t = run({ procs, windows: [win(1), win(2, { processId: 200, title: 'other' })] });
    expect(await t.result).toEqual({ closed: true, bounds: BOUNDS });
    expect(t.kill.mock.calls).toEqual([[100]]);
    expect(t.list).toHaveBeenCalledTimes(1);
  });

  it('свёрнутое окно: закрыто, а место неизвестно', async () => {
    const t = run({ windows: [win(1, { bounds: { x: -32000, y: -32000, width: 160, height: 28 } })] });
    expect(await t.result).toEqual({ closed: true });
  });

  it('окно исчезает не сразу — ждём', async () => {
    const world = { gone: false, time: 0 };
    const res = await closeDeadWindow({ id: 'abc', title: 'demo' }, {
      listWindows: () => (world.gone && world.time >= 500 ? [] : [win(1)]),
      listProcesses: async () => [GUI, CONPTY],
      killTree: async () => { world.gone = true; },
      now: () => world.time,
      wait: async (ms) => { world.time += ms; },
    });
    expect(res.closed).toBe(true);
  });
});

describe('closeDeadWindow: окно остаётся, никого не завершаем', () => {
  it.each([
    ['живой ssh в окне', { procs: [GUI, CONPTY, proc(103, 100, 'ssh.exe')] }, 'live ssh inside'],
    ['живой ssh под обёрткой', { procs: [GUI, CONPTY, WRAPPER, proc(103, 102, 'ssh.exe')] }, 'live ssh inside'],
    ['в окне чужая программа', { procs: [GUI, CONPTY, proc(103, 100, 'pwsh.exe')] }, 'pwsh.exe inside'],
    ['node не обёртка', { procs: [GUI, CONPTY, proc(103, 100, 'node.exe', 'node server.js')] }, 'node.exe inside'],
    ['node с копией обёртки', { procs: [GUI, CONPTY, proc(103, 100, 'node.exe', 'node C:\\w11m\\src\\claude-wt\\ssh-reconnect.js.bak')] }, 'node.exe inside'],
    ['обёртка только в аргументах node', { procs: [GUI, CONPTY, proc(103, 100, 'node.exe', 'node lint.js C:\\w11m\\src\\claude-wt\\ssh-reconnect.js')] }, 'node.exe inside'],
    ['чужой ssh-reconnect.js', { procs: [GUI, CONPTY, proc(103, 100, 'node.exe', 'node C:\\other\\ssh-reconnect.js')] }, 'node.exe inside'],
    ['заголовок у двух окон', { windows: [win(1), win(2, { processId: 200, title: '⠂ demo' })] }, '2 windows are titled demo'],
    ['нет окна с таким заголовком', { windows: [win(1, { title: 'demo-2' })] }, 'no window is titled demo'],
    ['у сессии нет имени', { title: '' }, 'no session title'],
    ['окно не WezTerm', { windows: [win(1, { path: WT })] }, 'not a WezTerm window'],
    ['у процесса два окна', { windows: [win(1), win(2, { title: 'other' })] }, 'process 100 holds 2 windows'],
    ['pid окна неизвестен', { windows: [win(1, { processId: 0 })] }, 'window has no process id'],
    ['процесса окна нет в списке', { procs: [CONPTY] }, 'process 100 is not a listed wezterm-gui.exe'],
    ['pid занят другой программой', { procs: [proc(100, 1, 'explorer.exe')] }, 'process 100 is not a listed wezterm-gui.exe'],
    ['список процессов не прочитан', { listProcesses: async () => { throw new Error('timeout'); } }, 'timeout'],
    ['окна не перечислены', { listWindows: () => { throw new Error('no desktop'); } }, 'no desktop'],
  ])('%s', async (_name, over, reason) => {
    const t = run(over);
    expect(await t.result).toEqual({ closed: false, reason });
    expect(t.kill).not.toHaveBeenCalled();
  });

  it('пока читались процессы, в окне с этим именем оказалось другое окно', async () => {
    let windows = [win(1)];
    const t = run({
      listWindows: () => windows,
      listProcesses: async () => { windows = [win(3, { processId: 300 })]; return [GUI, CONPTY]; },
    });
    expect(await t.result).toEqual({ closed: false, reason: 'the window changed while processes were read' });
    expect(t.kill).not.toHaveBeenCalled();
  });

  it('окно не исчезло за 3 с', async () => {
    const t = run({ killTree: async () => {} });
    expect(await t.result).toEqual({ closed: false, reason: 'the window is still open' });
    expect(t.world.time).toBe(3000);
  });

  it('taskkill отказал — окно на месте, причина его', async () => {
    const t = run({ killTree: async () => { throw new Error('Access is denied'); } });
    expect(await t.result).toEqual({ closed: false, reason: 'Access is denied' });
  });
});

describe('процессы Windows', () => {
  it('один запрос списка, поля приведены', async () => {
    const exec = vi.fn(async () => ({
      stdout: JSON.stringify([
        { ProcessId: 100, ParentProcessId: 1, Name: 'wezterm-gui.exe', c: null },
        { ProcessId: 102, ParentProcessId: 100, Name: 'node.exe', c: 'node ssh-reconnect.js' },
      ]),
    }));
    expect(await listProcesses(exec)).toEqual([GUI, proc(102, 100, 'node.exe', 'node ssh-reconnect.js')]);
    expect(exec).toHaveBeenCalledTimes(1);
    expect(exec.mock.calls[0][0]).toBe('powershell.exe');
  });

  it('ответ не список — ошибка', async () => {
    await expect(listProcesses(async () => ({ stdout: '' }))).rejects.toThrow();
    await expect(listProcesses(async () => ({ stdout: '{}' }))).rejects.toThrow('process list is not a list');
  });

  it('завершается дерево ровно этого pid', async () => {
    const exec = vi.fn(async () => ({}));
    await killTree(100, exec);
    expect(exec).toHaveBeenCalledWith('taskkill.exe', ['/PID', '100', '/T', '/F'], expect.any(Object));
  });
});

describe('closeDeadWindow: имя из слота', () => {
  // Заголовок слота демон пишет без значков, окно показывает со значком.
  it('окно «✳ demo» закрывается по имени без значка', async () => {
    const t = run({ windows: [win(1, { title: '✳ demo' })], title: 'demo' });
    expect(await t.result).toEqual({ closed: true, bounds: BOUNDS });
  });
});
