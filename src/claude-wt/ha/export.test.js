import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createHaExport, REFRESH_DELAY_MS } from './export.js';

const SESSIONS = [
  { id: 'a', title: 'alpha', open: true, agentState: 'review' },
  { id: 'b', title: 'beta', open: false, agentState: 'idle' },
];

function make(overrides = {}) {
  const publish = vi.fn();
  const exporter = createHaExport({
    winMan: {
      claudeWtSessions: vi.fn().mockReturnValue({ ok: true, sessions: SESSIONS }),
      ...overrides.winMan,
    },
    publish,
    log: vi.fn(),
    config: { base: 'home/room/pc/windows', homeassistant: { slots: 2, interval: 15 }, ...overrides.config },
  });
  return { exporter, publish };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('createHaExport', () => {
  // claude-wt выключен на машине (popstas-pc без V:): спрашивать сессии
  // незачем — отказ «claudeWt.enabled is false» шёл в лог error'ом каждые 15 с.
  describe('при claudeWt.enabled: false', () => {
    function makeOff() {
      const log = vi.fn();
      const claudeWtSessions = vi.fn().mockReturnValue({ ok: false, reason: 'claudeWt.enabled is false in config' });
      const publish = vi.fn();
      const exporter = createHaExport({
        winMan: { claudeWtSessions },
        publish,
        log,
        config: { base: 'b', homeassistant: { slots: 2, interval: 15 }, claudeWt: { enabled: false } },
      });
      return { exporter, log, claudeWtSessions, publish };
    }

    it('не спрашивает сессий и не заводит таймера', () => {
      const { exporter, claudeWtSessions, publish } = makeOff();
      exporter.start();
      vi.advanceTimersByTime(60000);
      exporter.refresh(0);
      vi.advanceTimersByTime(1000);
      expect(claudeWtSessions).not.toHaveBeenCalled();
      expect(publish).not.toHaveBeenCalled();
    });

    it('пишет в лог одну строку, сколько бы раз ни переподключались', () => {
      const { exporter, log } = makeOff();
      exporter.start();
      exporter.start();
      vi.advanceTimersByTime(60000);
      expect(log).toHaveBeenCalledTimes(1);
      expect(log.mock.calls[0][0]).toContain('claudeWt.enabled is false');
    });
  });

  it('в слоты идут только открытые сессии', () => {
    const { exporter } = make();
    exporter.start();
    expect(exporter.slots().find((s) => s.slot === 1).id).toBe('a');
    expect(exporter.slots().some((s) => s.id === 'b')).toBe(false);
  });

  it('конфиги переиздаются только при смене имён', () => {
    const { exporter, publish } = make();
    exporter.start();
    const configTopics = () => publish.mock.calls.filter(([t]) => t.startsWith('homeassistant/')).length;
    const afterFirst = configTopics();
    expect(afterFirst).toBeGreaterThan(0);
    vi.advanceTimersByTime(15000);
    expect(configTopics()).toBe(afterFirst);
  });

  it('признаки меток доски на сообщения и отпечаток имён не влияют', () => {
    // buildSlots общий с доской, а метки — только её дело.
    const published = (marks) => {
      vi.setSystemTime(1_000_000_000);
      // Признаки появляются на втором тике: сменись отпечаток, конфиги
      // переиздались бы.
      const claudeWtSessions = vi.fn()
        .mockReturnValueOnce({ ok: true, sessions: SESSIONS })
        .mockReturnValue({ ok: true, sessions: SESSIONS.map((s) => ({ ...s, ...marks })) });
      const { exporter, publish } = make({ winMan: { claudeWtSessions } });
      exporter.start();
      vi.advanceTimersByTime(15000);
      expect(claudeWtSessions).toHaveBeenCalledTimes(2);
      exporter.stop();
      return publish.mock.calls;
    };
    expect(published({
      agentAsks: true, agentShell: true, agentChildrenActive: true, agentQuestionOpen: true,
    })).toEqual(published({}));
  });

  it('повторный start переиздаёт конфиги: это переподключение к брокеру', () => {
    // Брокер, переживший перезапуск без сохранения retained, теряет конфиги
    // Discovery вместе с устройством claude_wt. Слепок имён переживал разрыв, а
    // start() выходил по уже заведённому таймеру, и устройство не возвращалось
    // в Home Assistant до ближайшей смены состава сессий.
    const { exporter, publish } = make();
    exporter.start();
    publish.mockClear();
    exporter.start();
    expect(publish.mock.calls.filter(([t]) => t.startsWith('homeassistant/')).length)
      .toBeGreaterThan(0);
  });

  it('повторный start не заводит второго таймера', () => {
    const { exporter, publish } = make();
    exporter.start();
    exporter.start();
    publish.mockClear();
    vi.advanceTimersByTime(15000);
    const states = publish.mock.calls.filter(([t]) => t.endsWith('/claude/slot/1')).length;
    expect(states).toBe(1);
  });

  it('состояния публикуются на каждом тике', () => {
    const { exporter, publish } = make();
    exporter.start();
    const stateTopics = () => publish.mock.calls.filter(([t]) => t.includes('/claude/slot/')).length;
    const afterFirst = stateTopics();
    vi.advanceTimersByTime(15000);
    expect(stateTopics()).toBeGreaterThan(afterFirst);
  });

  it('stop помечает устройство недоступным', () => {
    const { exporter, publish } = make();
    exporter.start();
    publish.mockClear();
    exporter.stop();
    expect(publish).toHaveBeenCalledWith(
      'home/room/pc/windows/claude/availability', 'offline', { retain: true, qos: 0 },
    );
  });

  it('start() снимает слоты сверх текущего числа — уменьшили slots, лишние не висят', () => {
    // `Session 10` пережил на этой машине уменьшение до девяти слотов: конфиг
    // лежит в брокере retained, и снять его может только пустая публикация.
    const { exporter, publish } = make();
    exporter.start();
    const cleared = publish.mock.calls.filter(([, payload]) => payload === '');
    expect(cleared.some(([t]) => t === 'homeassistant/switch/claude_wt/slot_3/config')).toBe(true);
    expect(cleared.some(([t]) => t === 'home/room/pc/windows/claude/slot/3')).toBe(true);
    // Живые слоты (их два) чистка не трогает.
    expect(cleared.some(([t]) => t.includes('slot_1/config'))).toBe(false);
    expect(cleared.every(([, , opts]) => opts.retain === true)).toBe(true);
  });

  it('enabled: false не публикует ничего', () => {
    const { exporter, publish } = make({ config: { homeassistant: { enabled: false } } });
    exporter.start();
    expect(publish).not.toHaveBeenCalled();
  });

  it('enabled: false не читает сессий вовсе — ни на старте, ни по таймеру, ни на refresh', () => {
    // Выключатель нужен ради сетевого диска: выключенный экспорт, который всё
    // равно перечитывает V:, ничего бы не выключал.
    const claudeWtSessions = vi.fn().mockReturnValue({ ok: true, sessions: SESSIONS });
    const { exporter } = make({ winMan: { claudeWtSessions }, config: { homeassistant: { enabled: false } } });
    exporter.start();
    exporter.refresh();
    vi.advanceTimersByTime(60000);
    expect(claudeWtSessions).not.toHaveBeenCalled();
  });

  it('при openOnly (умолчание) состояние агента просится только у открытых сессий', () => {
    // Полный список читает state.json и meta.json на каждый слот с сетевого
    // диска: на ноутбуке 458 слотов давали ~900 обращений по SMB за проход и
    // занимали службу секунд на десять.
    const claudeWtSessions = vi.fn().mockReturnValue({ ok: true, sessions: SESSIONS });
    const { exporter } = make({ winMan: { claudeWtSessions } });
    exporter.start();
    expect(claudeWtSessions).toHaveBeenCalledWith({ openOnly: true });
  });

  it('openOnly: false — закрытые идут в слоты, и состояние читается у всех', () => {
    const claudeWtSessions = vi.fn().mockReturnValue({ ok: true, sessions: SESSIONS });
    const { exporter, publish } = make({
      winMan: { claudeWtSessions },
      config: { homeassistant: { slots: 2, interval: 15, openOnly: false } },
    });
    exporter.start();
    expect(claudeWtSessions).toHaveBeenCalledWith({ openOnly: false });
    // Закрытая `beta` попала в слоты — её имя ушло в публикации.
    expect(publish.mock.calls.some(([, payload]) => String(payload).includes('beta'))).toBe(true);
  });

  it('сбой чтения сессий не роняет таймер', () => {
    const { exporter } = make({
      winMan: { claudeWtSessions: vi.fn(() => { throw new Error('SMB timeout'); }) },
    });
    exporter.start();
    expect(() => vi.advanceTimersByTime(15000)).not.toThrow();
  });

  it('homeassistant.sessionsSort доезжает до buildSlots и реально меняет порядок слотов', () => {
    // p дороже (agentCostUsd 5), q дешевле (agentCostUsd 1), но по имени q раньше
    // p — 'alpha' < 'bravo'. Сортировки cost и name дают противоположный порядок,
    // так что тест падает, если sessionsSort по дороге теряется.
    const sessions = [
      { id: 'p', title: 'bravo', open: true, agentState: 'idle', agentCostUsd: 5 },
      { id: 'q', title: 'alpha', open: true, agentState: 'idle', agentCostUsd: 1 },
    ];
    const claudeWtSessions = vi.fn().mockReturnValue({ ok: true, sessions });

    const { exporter: byCost } = make({
      winMan: { claudeWtSessions },
      config: { homeassistant: { slots: 2, interval: 15, sessionsSort: 'cost' } },
    });
    byCost.start();
    expect(byCost.slots().filter((s) => s.id).map((s) => s.id)).toEqual(['p', 'q']);

    const { exporter: byName } = make({
      winMan: { claudeWtSessions },
      config: { homeassistant: { slots: 2, interval: 15, sessionsSort: 'name' } },
    });
    byName.start();
    expect(byName.slots().filter((s) => s.id).map((s) => s.id)).toEqual(['q', 'p']);
  });

  it('без sessionsSort слоты идут по свежести активности, а не по цене', () => {
    // Умолчание HA — `recent`, своё, не унаследованное от пикера ('cost'):
    // дорогая, но давно брошенная сессия не должна вытеснять работающую.
    const sessions = [
      { id: 'rich', title: 'bravo', open: true, agentState: 'idle', agentCostUsd: 40, lastActivity: 100 },
      { id: 'fresh', title: 'charlie', open: true, agentState: 'idle', agentCostUsd: 1, lastActivity: 900 },
    ];
    const { exporter } = make({
      winMan: { claudeWtSessions: vi.fn().mockReturnValue({ ok: true, sessions }) },
    });
    exporter.start();
    expect(exporter.slots().filter((s) => s.id).map((s) => s.id)).toEqual(['fresh', 'rich']);
  });

  it('refresh() публикует ровно один внеочередной экспорт, а второй refresh() до него не добавляет ещё один', () => {
    const claudeWtSessions = vi.fn().mockReturnValue({ ok: true, sessions: SESSIONS });
    const { exporter } = make({ winMan: { claudeWtSessions } });
    exporter.start();
    expect(claudeWtSessions).toHaveBeenCalledTimes(1);

    exporter.refresh();
    exporter.refresh(); // пока первый не отработал — второй таймер не заводится
    vi.advanceTimersByTime(REFRESH_DELAY_MS);
    expect(claudeWtSessions).toHaveBeenCalledTimes(2);
  });

  it('stop() гасит отложенный refresh() — после остановки тик не срабатывает', () => {
    const claudeWtSessions = vi.fn().mockReturnValue({ ok: true, sessions: SESSIONS });
    const { exporter } = make({ winMan: { claudeWtSessions } });
    exporter.start();
    expect(claudeWtSessions).toHaveBeenCalledTimes(1);

    exporter.refresh();
    exporter.stop();
    vi.advanceTimersByTime(REFRESH_DELAY_MS);
    expect(claudeWtSessions).toHaveBeenCalledTimes(1);
  });

  it('slotOff публикует слот целиком с state: off, а не голый state', () => {
    const { exporter, publish } = make();
    exporter.start();
    publish.mockClear();

    exporter.slotOff(1);

    expect(publish).toHaveBeenCalledTimes(1);
    const [topic, payload, opts] = publish.mock.calls[0];
    expect(topic).toBe('home/room/pc/windows/claude/slot/1');
    expect(opts).toEqual({ retain: true, qos: 0 });
    const body = JSON.parse(payload);
    expect(body.state).toBe('off');
    // Голая нагрузка state стёрла бы текст, сводку и цифры, которые сидят в том
    // же топике — проверяем, что они приехали вместе с флагом.
    expect(body.text).toBeTruthy();
    expect(Object.keys(body).length).toBeGreaterThan(1);
  });

  it('слот публикуется с vendor: claude у строки без поля, codex и метка cx: у codex', () => {
    const { exporter, publish } = make({
      winMan: {
        claudeWtSessions: vi.fn().mockReturnValue({
          ok: true,
          sessions: [
            { id: 'a', title: 'alpha', open: true, agentState: 'review' },
            { id: 'x', title: 'bus-smoke-codex', open: true, agentState: 'active', vendor: 'codex' },
          ],
        }),
      },
    });
    exporter.start();
    const bodies = publish.mock.calls
      .filter(([t, payload]) => /\/claude\/slot\/\d+$/.test(t) && payload)
      .map(([, payload]) => JSON.parse(payload));
    const byId = Object.fromEntries(bodies.map(b => [b.session_id, b]));
    expect(byId.a).toMatchObject({ vendor: 'claude', text: '! alpha' });
    expect(byId.x).toMatchObject({ vendor: 'codex', text: '> cx:bus-smoke-codex' });
  });

  it('slotOff по неизвестному номеру слота ничего не публикует', () => {
    const { exporter, publish } = make();
    exporter.start();
    publish.mockClear();

    exporter.slotOff(99);

    expect(publish).not.toHaveBeenCalled();
  });
  describe('дети в тихих режимах звонка (решение Стаса 05.12)', () => {
    const FAMILY = [
      { id: 'head', title: 'head', open: true, agentState: 'review', lastActivity: 300 },
      { id: 'kid', title: 'kid', open: true, agentState: 'review', lastActivity: 200 },
      { id: 'asks', title: 'asks', open: true, agentState: 'question', lastActivity: 100 },
    ];
    function run(muted, sessions = FAMILY, kids = ['kid', 'asks']) {
      const publish = vi.fn();
      const childIds = vi.fn(() => new Set(kids));
      createHaExport({
        winMan: { claudeWtSessions: () => ({ ok: true, sessions }) },
        publish,
        log: vi.fn(),
        config: { base: 'b', homeassistant: { slots: 3, interval: 15 } },
        childIds,
        childrenMuted: () => muted,
      }).start();
      const bodies = publish.mock.calls
        .filter(([t, p]) => p && (/\/claude\/slot\/\d+$/.test(t) || t.endsWith('/summary')))
        .map(([t, p]) => [t, JSON.parse(p)]);
      const slots = Object.fromEntries(bodies
        .filter(([t]) => !t.endsWith('/summary')).map(([, b]) => [b.session_id, b.status]));
      const summary = bodies.find(([t]) => t.endsWith('/summary'))[1];
      return { slots, summary, childIds };
    }

    it('тихий режим: ребёнок в review не горит в слоте и не считается в waiting', () => {
      const { slots, summary } = run(true);
      expect(slots).toEqual({ head: 'review', kid: 'idle', asks: 'question' });
      expect(summary.waiting).toBe(2);
    });

    it('режим all — как раньше', () => {
      const { slots, summary, childIds } = run(false);
      expect(slots).toEqual({ head: 'review', kid: 'review', asks: 'question' });
      expect(summary.waiting).toBe(3);
      // Список детей в режиме all не нужен.
      expect(childIds).not.toHaveBeenCalled();
    });

    it('тихий режим: idle с attention у ребёнка тоже не ждёт', () => {
      const sessions = FAMILY.map((s) => (s.id === 'kid' ? { ...s, agentState: 'idle', agentEvent: 'attention' } : s));
      const { slots, summary } = run(true, sessions);
      expect(slots.kid).toBe('idle');
      expect(summary.waiting).toBe(2);
      // В режиме all тот же ребёнок ждёт.
      expect(run(false, sessions).summary.waiting).toBe(3);
    });

    it('тихий режим, но список детей пуст (не прочитан) — как раньше', () => {
      const { slots, summary } = run(true, FAMILY, []);
      expect(slots.kid).toBe('review');
      expect(summary.waiting).toBe(3);
    });

    it('«непросмотрено» ребёнка горит и в тихом режиме', () => {
      const sessions = FAMILY.map((s) => (s.id === 'kid' ? { ...s, agentUnread: true } : s));
      const { slots, summary } = run(true, sessions);
      expect(slots.kid).toBe('review');
      expect(summary.waiting).toBe(3);
    });
  });
});
