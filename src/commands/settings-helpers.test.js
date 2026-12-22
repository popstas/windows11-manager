import { describe, it, expect, vi, afterEach } from 'vitest';
import { matchesQuery, createAutosaver, normalizeLines, sameJson, applySearch, buildSaveJobs } from '../../tauri-app/src/settings-helpers.js';

// Чистая логика окна настроек трея (tauri-app/src/settings.js): поиск по
// полям и автосохранение. DOM здесь нет — только то, что от него не зависит.

describe('matchesQuery', () => {
  it('пустой запрос совпадает со всем', () => expect(matchesQuery(['x'], '  ')).toBe(true));
  it('ключ конфига по куску, без регистра', () =>
    expect(matchesQuery(['Red cards (min)', 'claudeWt.cacheRedMin'], 'CACHE')).toBe(true));
  it('нет совпадения', () => expect(matchesQuery(['MQTT Host', 'mqtt_host'], 'icon')).toBe(false));
  it('пробелы по краям запроса не мешают', () => expect(matchesQuery(['MQTT Host'], ' host ')).toBe(true));
});

/** save, который держится незавершённым, пока тест сам его не отпустит. */
function heldSave() {
  const pending = [];
  let running = 0;
  let maxRunning = 0;
  const save = vi.fn(() => {
    running += 1;
    maxRunning = Math.max(maxRunning, running);
    return new Promise((resolve, reject) => {
      pending.push({
        resolve: () => { running -= 1; resolve(); },
        reject: (e) => { running -= 1; reject(e); },
      });
    });
  });
  return { save, pending, maxRunning: () => maxRunning };
}

describe('createAutosaver', () => {
  afterEach(() => vi.useRealTimers());

  it('debounce: две правки за 400 мс — один save', async () => {
    vi.useFakeTimers();
    const save = vi.fn().mockResolvedValue();
    const a = createAutosaver({ delayMs: 400, save });
    a.schedule(); await vi.advanceTimersByTimeAsync(200); a.schedule();
    await vi.advanceTimersByTimeAsync(399); expect(save).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1); expect(save).toHaveBeenCalledTimes(1);
  });

  it('правка во время идущего save — ровно один следующий save после него, не параллельно', async () => {
    vi.useFakeTimers();
    const h = heldSave();
    const a = createAutosaver({ delayMs: 400, save: h.save });
    a.schedule();
    await vi.advanceTimersByTimeAsync(400);
    expect(h.save).toHaveBeenCalledTimes(1);
    a.schedule();
    await vi.advanceTimersByTimeAsync(400);
    a.schedule();
    await vi.advanceTimersByTimeAsync(400);
    expect(h.save).toHaveBeenCalledTimes(1);
    h.pending[0].resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(h.save).toHaveBeenCalledTimes(2);
    h.pending[1].resolve();
    await vi.advanceTimersByTimeAsync(1000);
    expect(h.save).toHaveBeenCalledTimes(2);
    expect(h.maxRunning()).toBe(1);
    expect(a.pending()).toBe(false);
  });

  it('flush сразу пишет отложенное и ждёт его', async () => {
    vi.useFakeTimers();
    const save = vi.fn().mockResolvedValue();
    const a = createAutosaver({ delayMs: 400, save });
    a.schedule();
    expect(a.pending()).toBe(true);
    await a.flush();
    expect(save).toHaveBeenCalledTimes(1);
    expect(a.pending()).toBe(false);
    await vi.advanceTimersByTimeAsync(1000);
    expect(save).toHaveBeenCalledTimes(1);
  });

  it('flush во время идущего save ждёт его и отложенный следом', async () => {
    vi.useFakeTimers();
    const h = heldSave();
    const a = createAutosaver({ delayMs: 400, save: h.save });
    a.schedule();
    await vi.advanceTimersByTimeAsync(400);
    a.schedule();
    let done = false;
    const flushed = a.flush().then(() => { done = true; });
    await vi.advanceTimersByTimeAsync(0);
    expect(done).toBe(false);
    h.pending[0].resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(h.save).toHaveBeenCalledTimes(2);
    expect(done).toBe(false);
    h.pending[1].resolve();
    await flushed;
    expect(h.maxRunning()).toBe(1);
    expect(a.pending()).toBe(false);
  });

  it('flush без правок не зовёт save', async () => {
    const save = vi.fn().mockResolvedValue();
    const a = createAutosaver({ delayMs: 400, save });
    await a.flush();
    expect(save).not.toHaveBeenCalled();
  });

  it('отказ save не выключает автосохранение и не вешает flush', async () => {
    vi.useFakeTimers();
    const save = vi.fn().mockRejectedValueOnce(new Error('bad')).mockResolvedValue();
    const a = createAutosaver({ delayMs: 400, save });
    a.schedule();
    await vi.advanceTimersByTimeAsync(400);
    expect(save).toHaveBeenCalledTimes(1);
    expect(a.pending()).toBe(false);
    a.schedule();
    await vi.advanceTimersByTimeAsync(400);
    expect(save).toHaveBeenCalledTimes(2);
    save.mockRejectedValueOnce(new Error('bad again'));
    a.schedule();
    await expect(a.flush()).resolves.toBeUndefined();
    expect(save).toHaveBeenCalledTimes(3);
    expect(a.pending()).toBe(false);
  });
});

it('normalizeLines', () => expect(normalizeLines(' 1,6 \n\n1,7\n')).toBe('1,6\n1,7'));
it('sameJson', () => {
  expect(sameJson({ a: [1] }, { a: [1] })).toBe(true);
  expect(sameJson({ a: [1] }, { a: [2] })).toBe(false);
});

// --- поддельный DOM для applySearch ------------------------------------------
// Ровно столько, сколько нужно: classList, dataset, hidden, textContent, дети и
// querySelectorAll по простым селекторам `tag.class[data-x]` через запятую.

function fakeClassList(initial = []) {
  const set = new Set(initial);
  return {
    add: (c) => set.add(c),
    remove: (c) => set.delete(c),
    contains: (c) => set.has(c),
    toggle: (c, force) => {
      const on = force === undefined ? !set.has(c) : force;
      if (on) set.add(c); else set.delete(c);
      return on;
    },
  };
}

function el(tag, { cls = [], data = {}, id = '', text = '', hidden = false } = {}, children = []) {
  const node = { tagName: tag.toUpperCase(), classList: fakeClassList(cls), dataset: { ...data }, id, hidden, children };
  Object.defineProperty(node, 'textContent', { get: () => text + children.map((c) => c.textContent).join(' ') });
  node.querySelectorAll = (selector) => descendants(node).filter((n) => matchesSelector(n, selector));
  node.querySelector = (selector) => node.querySelectorAll(selector)[0] ?? null;
  return node;
}

function descendants(node) {
  return node.children.flatMap((c) => [c, ...descendants(c)]);
}

function matchesSelector(node, selector) {
  return selector.split(',').some((one) => {
    const m = one.trim().match(/^([a-z]+)?((?:\.[\w-]+)*)(?:\[data-([\w-]+)\])?$/);
    if (!m) throw new Error(`fake DOM: unsupported selector ${one}`);
    const [, tag, classes, data] = m;
    if (tag && node.tagName !== tag.toUpperCase()) return false;
    for (const c of classes.split('.').filter(Boolean)) if (!node.classList.contains(c)) return false;
    if (data && !(data in node.dataset)) return false;
    return true;
  });
}

function field(label, control, small = '') {
  return el('div', { cls: ['field'] }, [el('label', { text: label }), control, ...(small ? [el('small', { text: small })] : [])]);
}

function fakeWindow() {
  const placementHelp = el('div', { cls: ['placement-help'], data: { placementHelp: 'free' }, hidden: true });
  const cache = field('Red cards (min)', el('input', { id: 'cfg_claude_wt_cache_red_min', data: { cfg: 'claudeWt.cacheRedMin' } }));
  const compactGroup = el('h3', { cls: ['group'], text: 'Compaction' });
  const compactNote = el('p', { cls: ['tab-note'], text: 'Dims sessions' });
  const compact = field('Dim after', el('input', { id: 'cfg_compact', data: { cfg: 'claudeWt.dashboard.compactStaleMinutes' } }), 'minutes');
  const dash = el('section', { data: { tab: 'cw-dashboard', title: 'Dashboard' } }, [
    el('p', { cls: ['tab-note'], text: 'YAML fields' }), cache, compactGroup, compactNote, compact, placementHelp,
  ]);
  const host = field('MQTT Host', el('input', { id: 'mqtt_host' }), 'Bare host');
  const mqtt = el('section', { data: { tab: 'mqtt', title: 'MQTT' } }, [host]);
  const log = el('section', { data: { tab: 'log' } }, [el('pre', { id: 'log-view', text: 'cache cache' })]);
  const tabs = ['cw-dashboard', 'mqtt', 'log'].map((tab) => el('button', { cls: ['tab'], data: { tab } }));
  const body = el('body', {}, [el('nav', { id: 'tabs' }, tabs), el('form', {}, [dash, mqtt, log])]);
  return { body, dash, mqtt, log, cache, compact, compactGroup, compactNote, host, tabs, placementHelp };
}

const miss = (n) => n.classList.contains('search-miss');

describe('applySearch', () => {
  it('запрос cache: видно секцию с cacheRedMin, вторая спрятана, её вкладка приглушена', () => {
    const w = fakeWindow();
    const { hits } = applySearch(w.body, 'cache');
    expect(hits).toEqual({ 'cw-dashboard': 1, mqtt: 0 });
    expect(w.body.classList.contains('searching')).toBe(true);
    expect(miss(w.dash)).toBe(false);
    expect(miss(w.cache)).toBe(false);
    expect(miss(w.compact)).toBe(true);
    expect(miss(w.mqtt)).toBe(true);
    expect(w.tabs[0].classList.contains('no-hits')).toBe(false);
    expect(w.tabs[1].classList.contains('no-hits')).toBe(true);
    expect(miss(w.log)).toBe(false);
  });

  it('группа и заметка без совпавших полей прячутся, с совпавшим — видны', () => {
    const w = fakeWindow();
    applySearch(w.body, 'cache');
    expect(miss(w.compactGroup)).toBe(true);
    expect(miss(w.compactNote)).toBe(true);
    applySearch(w.body, 'minutes');
    expect(miss(w.compactGroup)).toBe(false);
    expect(miss(w.compactNote)).toBe(false);
    expect(miss(w.cache)).toBe(true);
  });

  it('совпадает по подписи, подсказке и id', () => {
    const w = fakeWindow();
    expect(applySearch(w.body, 'red cards').hits['cw-dashboard']).toBe(1);
    expect(applySearch(w.body, 'bare HOST').hits.mqtt).toBe(1);
    expect(applySearch(w.body, 'mqtt_host').hits.mqtt).toBe(1);
  });

  it('пустой запрос возвращает всё как было, атрибут hidden не трогается', () => {
    const w = fakeWindow();
    applySearch(w.body, 'cache');
    applySearch(w.body, '');
    const all = [w.body, ...descendants(w.body)];
    expect(all.filter(miss)).toEqual([]);
    expect(w.tabs.some((t) => t.classList.contains('no-hits'))).toBe(false);
    expect(w.body.classList.contains('searching')).toBe(false);
    expect(w.placementHelp.hidden).toBe(true);
    expect(all.filter((n) => n !== w.placementHelp).some((n) => n.hidden)).toBe(false);
  });
});

describe('buildSaveJobs', () => {
  const base = () => ({
    settings: { mqtt_host: 'a', mqtt_port: 1883 },
    settingsSaved: { mqtt_host: 'a', mqtt_port: 1883 },
    settingsLoadFailed: false,
    tileZones: '1,6\n1,7',
    tileZonesSaved: '1,6\n1,7',
    tileZonesLoadFailed: false,
    defaultZones: '1,1',
    defaultZonesSaved: '1,1',
    defaultZonesLoadFailed: false,
    headZones: '1: 3,4',
    headZonesSaved: '1: 3,4',
    headZonesLoadFailed: false,
    claudePatch: {},
    claudeConfigLoadFailed: false,
  });

  it('ничего не изменилось — ни одного вызова', () =>
    expect(buildSaveJobs(base())).toEqual({ jobs: [], blocked: [] }));

  it('изменён только mqtt_host — пишется только tray store', () =>
    expect(buildSaveJobs({ ...base(), settings: { mqtt_host: 'b', mqtt_port: 1883 } })).toEqual({ jobs: ['settings'], blocked: [] }));

  it('зоны, отличающиеся только пробелами и пустыми строками, не пишутся', () =>
    expect(buildSaveJobs({ ...base(), tileZones: ' 1,6 \n\n1,7\n', headZones: '1: 3,4\n' })).toEqual({ jobs: [], blocked: [] }));

  it('изменённые зоны пишутся в порядке хранилищ', () =>
    expect(buildSaveJobs({ ...base(), tileZones: '1,6', headZones: '2: 5,6', settings: { mqtt_host: 'b', mqtt_port: 1883 }, claudePatch: { 'claudeWt.interval': 2000 } }))
      .toEqual({ jobs: ['settings', 'tileZones', 'headZones', 'claudeConfig'], blocked: [] }));

  it('изменённые default zones пишутся между tile и head', () =>
    expect(buildSaveJobs({ ...base(), tileZones: '1,6', defaultZones: '2,3', headZones: '2: 5,6' }).jobs)
      .toEqual(['tileZones', 'defaultZones', 'headZones']));

  it('default zones не загрузились — пустое поле не стирает ключ', () =>
    expect(buildSaveJobs({ ...base(), defaultZones: '', defaultZonesLoadFailed: true }))
      .toEqual({ jobs: [], blocked: ['defaultZones'] }));

  it('YAML не загрузился — правка не пишется, а помечается', () =>
    expect(buildSaveJobs({ ...base(), claudePatch: { 'claudeWt.cacheRedMin': 25 }, claudeConfigLoadFailed: true }))
      .toEqual({ jobs: [], blocked: ['claudeConfig'] }));

  it('tray store не загрузился — пустая форма не стирает MQTT', () =>
    expect(buildSaveJobs({ ...base(), settings: { mqtt_host: 'b', mqtt_port: 1883 }, settingsLoadFailed: true }))
      .toEqual({ jobs: [], blocked: ['settings'] }));

  it('зоны не загрузились — их правка не пишется, соседняя пишется', () =>
    expect(buildSaveJobs({ ...base(), tileZones: '', tileZonesLoadFailed: true, headZones: '9: 1,2', headZonesLoadFailed: true, settings: { mqtt_host: 'b', mqtt_port: 1883 } }))
      .toEqual({ jobs: ['settings'], blocked: ['tileZones', 'headZones'] }));

  it('не загрузилось, но не тронуто — не помечается', () =>
    expect(buildSaveJobs({ ...base(), settingsLoadFailed: true, tileZonesLoadFailed: true, headZonesLoadFailed: true, claudeConfigLoadFailed: true }))
      .toEqual({ jobs: [], blocked: [] }));
});
