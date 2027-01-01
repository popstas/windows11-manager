import { describe, it, expect } from 'vitest';
import { createLoginRequests, RESULTS } from './login-requests.js';

const MIN = 60_000;
const flush = () => new Promise((resolve) => setImmediate(resolve));

/** Очередь с подставными часами и пикером: `answer` — что пикер отвечает на сообщение. */
function setup({ answer = async () => ({ ok: true }) } = {}) {
  const clock = { t: 1_000_000 };
  const sent = [];
  const logged = [];
  let n = 0;
  const logins = createLoginRequests({
    now: () => clock.t,
    newId: () => `req-${++n}`,
    sendToPicker: (message) => { sent.push(message); return answer(message); },
    log: (line) => logged.push(line),
  });
  const ask = (over = {}) => logins.add({ id: 's1', who: 'fix-parser', service: 'demo-admin', reason: 'check prices', ...over });
  const shown = () => sent.filter((m) => m.login).map((m) => m.login.request);
  return { logins, clock, sent, logged, ask, shown };
}

const pending = { state: 'pending' };
const done = (result) => ({ state: 'done', result });

describe('login-requests', () => {
  it('просьба уходит пикеру, итог пикера отдаётся по request', async () => {
    const { logins, sent, ask } = setup();
    expect(ask()).toEqual({ request: 'req-1' });
    await flush();
    expect(sent).toEqual([{ login: { request: 'req-1', who: 'fix-parser', service: 'demo-admin', reason: 'check prices' } }]);
    expect(logins.state('req-1')).toEqual(pending);
    expect(logins.result({ request: 'req-1', result: 'signed_in' })).toEqual({});
    expect(logins.state('req-1')).toEqual(done('signed_in'));
    await flush();
    // Пикер сам закончил: отменять нечего.
    expect(sent).toHaveLength(1);
  });

  it('второй запрос ждёт итога первого', async () => {
    const { logins, ask, shown } = setup();
    ask();
    ask({ id: 's2' });
    await flush();
    expect(shown()).toEqual(['req-1']);
    expect(logins.state('req-2')).toEqual(pending);
    logins.result({ request: 'req-1', result: 'denied' });
    await flush();
    expect(shown()).toEqual(['req-1', 'req-2']);
  });

  it('пять ждут, шестой — busy', async () => {
    const { logins, ask, shown } = setup();
    for (let i = 1; i <= 6; i++) ask({ id: `s${i}` });
    await flush();
    expect(logins.state('req-5')).toEqual(pending);
    expect(logins.state('req-6')).toEqual(done('busy'));
    expect(shown()).toEqual(['req-1']);
  });

  it('тот же сервис от той же сессии заменяет прежний: пикеру сначала отмена, потом новый', async () => {
    const { logins, sent, ask } = setup();
    ask();
    await flush();
    ask({ reason: 'again' });
    await flush();
    expect(logins.state('req-1')).toEqual(done('error'));
    expect(logins.state('req-2')).toEqual(pending);
    expect(sent.slice(1)).toEqual([{ loginCancel: 'req-1' }, { login: { request: 'req-2', who: 'fix-parser', service: 'demo-admin', reason: 'again' } }]);
  });

  it('замена ждущего держит его место и не упирается в предел', async () => {
    const { logins, ask, shown } = setup();
    for (let i = 1; i <= 5; i++) ask({ id: `s${i}` });
    ask({ id: 's2' });
    await flush();
    expect(logins.state('req-6')).toEqual(pending);
    logins.result({ request: 'req-1', result: 'signed_in' });
    await flush();
    expect(shown()).toEqual(['req-1', 'req-6']);
  });

  it('другой сервис той же сессии — отдельный запрос', async () => {
    const { logins, ask } = setup();
    ask();
    ask({ service: 'demo-mail' });
    expect(logins.state('req-1')).toEqual(pending);
    expect(logins.state('req-2')).toEqual(pending);
  });

  it('срок 30 минут — timeout, пикеру отмена, очередь идёт дальше', async () => {
    const { logins, clock, sent, ask, shown } = setup();
    ask();
    await flush();
    clock.t += 10 * MIN;
    ask({ id: 's2' });
    clock.t += 20 * MIN - 1;
    expect(logins.state('req-1')).toEqual(pending);
    clock.t += 1;
    expect(logins.state('req-1')).toEqual(done('timeout'));
    expect(logins.state('req-2')).toEqual(pending);
    await flush();
    expect(sent.slice(1)).toEqual([{ loginCancel: 'req-1' }, { login: expect.objectContaining({ request: 'req-2' }) }]);
    expect(shown()).toEqual(['req-1', 'req-2']);
  });

  it('просроченный ждущий пикеру не показывается', async () => {
    const { logins, clock, sent, ask } = setup();
    ask();
    ask({ id: 's2' });
    await flush();
    clock.t += 30 * MIN;
    logins.services();
    logins.state('req-1');
    await flush();
    expect(sent.slice(1)).toEqual([{ loginCancel: 'req-1' }]);
    expect(logins.state('req-2')).toEqual(done('timeout'));
  });

  it('отмена: показанному — loginCancel и следующий; чужой id не отменяет', async () => {
    const { logins, sent, ask, shown } = setup();
    ask();
    ask({ id: 's2' });
    await flush();
    expect(logins.cancel({ id: 's2', cancel: 'req-1' })).toEqual({});
    expect(logins.state('req-1')).toEqual(pending);
    expect(logins.cancel({ id: 's1', cancel: 'req-1' })).toEqual({});
    await flush();
    expect(logins.state('req-1')).not.toEqual(pending);
    expect(sent[1]).toEqual({ loginCancel: 'req-1' });
    expect(shown()).toEqual(['req-1', 'req-2']);
    // Повтор и незнакомый — без ошибки.
    expect(logins.cancel({ id: 's1', cancel: 'req-1' })).toEqual({});
    expect(logins.cancel({ id: 's1', cancel: 'nope' })).toEqual({});
  });

  it('отмена ждущего в канал ничего не шлёт', async () => {
    const { logins, sent, ask } = setup();
    ask();
    ask({ id: 's2' });
    logins.cancel({ id: 's2', cancel: 'req-2' });
    await flush();
    expect(sent).toHaveLength(1);
  });

  it('отмена уходит после просьбы, даже если пикер ещё не ответил', async () => {
    let release;
    const { logins, sent, ask } = setup({ answer: (m) => (m.login ? new Promise((r) => { release = r; }) : Promise.resolve({ ok: true })) });
    ask();
    await flush();
    logins.cancel({ id: 's1', cancel: 'req-1' });
    await flush();
    expect(sent).toHaveLength(1);
    release({ ok: true });
    await flush();
    expect(sent[1]).toEqual({ loginCancel: 'req-1' });
  });

  it('закрытая до отправки просьба пикеру не уходит, отмена по ней тоже', async () => {
    let release;
    const { logins, sent, ask } = setup({ answer: (m) => (m.login && !release ? new Promise((r) => { release = r; }) : Promise.resolve({ ok: true })) });
    ask();
    await flush();
    // Пока пикер отвечает на первую, её заменяют дважды: вторая до пикера дойти не должна.
    ask();
    ask();
    await flush();
    release({ ok: true });
    await flush();
    await flush();
    expect(sent.map((m) => m.login?.request ?? `-${m.loginCancel}`)).toEqual(['req-1', '-req-1', 'req-3']);
    expect(logins.state('req-3')).toEqual(pending);
  });

  it('история итогов ограничена: старые вытесняются', () => {
    const { logins, ask } = setup();
    for (let i = 1; i <= 1100; i++) ask({ id: `s${i}` });
    expect(logins.state('req-6')).toEqual(done('timeout'));
    expect(logins.state('req-1100')).toEqual(done('busy'));
  });

  it('пикер не взял (нет, старый, молчит, исключение) — error, отмена вдогонку, дальше по очереди', async () => {
    for (const answer of [async () => ({ ok: false, reason: 'пикер не принял' }), async () => { throw new Error('boom'); }]) {
      const { logins, sent, ask } = setup({ answer });
      ask();
      ask({ id: 's2' });
      await flush();
      await flush();
      expect(logins.state('req-1')).toEqual(done('error'));
      expect(logins.state('req-2')).toEqual(done('error'));
      expect(sent).toContainEqual({ loginCancel: 'req-1' });
    }
  });

  it('итог вне списка — отказ, в память не попадает; итог закрытому или чужому request не меняет ничего', async () => {
    const { logins, logged, ask } = setup();
    ask();
    ask({ id: 's2' });
    await flush();
    expect(logins.result({ request: 'req-1', result: 'hunter2' })).toEqual({ error: 'bad result' });
    expect(logins.result({ request: 'req-1' })).toEqual({ error: 'bad result' });
    expect(logins.result({ result: 'denied' })).toEqual({ error: 'bad request' });
    expect(logins.state('req-1')).toEqual(pending);
    expect(logged.join('\n')).not.toContain('hunter2');
    // req-2 пикеру ещё не показан: итога по нему быть не может.
    logins.result({ request: 'req-2', result: 'signed_in' });
    expect(logins.state('req-2')).toEqual(pending);
    logins.result({ request: 'req-1', result: 'denied' });
    logins.result({ request: 'req-1', result: 'signed_in' });
    expect(logins.state('req-1')).toEqual(done('denied'));
  });

  it('все итоги контракта принимаются', async () => {
    expect([...RESULTS].sort()).toEqual(['busy', 'denied', 'error', 'form_not_found', 'no_tab', 'phone_pending', 'rejected', 'several_tabs', 'signed_in', 'timeout', 'unknown_service', 'vault_locked', 'wrong_origin']);
  });

  it('незнакомый request (служба перезапущена, давно закрыт) — timeout', async () => {
    const { logins, clock, ask } = setup();
    expect(logins.state('nope')).toEqual(done('timeout'));
    ask();
    await flush();
    logins.result({ request: 'req-1', result: 'signed_in' });
    clock.t += 30 * MIN;
    logins.services();
    expect(logins.state('req-1')).toEqual(done('timeout'));
  });

  it('кривая просьба — отказ, пикеру ничего', async () => {
    const { logins, sent, ask } = setup();
    for (const over of [
      { id: '' }, { id: 5 }, { who: undefined }, { service: 'a b' }, { service: 'x'.repeat(101) }, { reason: '  ' },
      { reason: 'я'.repeat(201) }, { who: 'x'.repeat(201) },
    ]) expect(ask(over)).toEqual({ error: 'bad request' });
    for (const body of [null, [], 'x']) expect(logins.add(body)).toEqual({ error: 'bad request' });
    await flush();
    expect(sent).toEqual([]);
    expect(ask({ reason: 'я'.repeat(200) })).toEqual({ request: 'req-1' });
  });

  /** Пикер, чей канал открывается не сразу: пока `open` ложь, сообщение не доставлено. */
  function starting() {
    const picker = { open: false, got: [] };
    const answer = async (m) => {
      if (!picker.open) return { ok: false, reason: 'пикер не запущен', absent: true };
      picker.got.push(m.login ? m.login.request : `-${m.loginCancel}`);
      return { ok: true };
    };
    return { picker, ...setup({ answer }) };
  }
  /** Опрос CLI: он и толкает повтор. */
  async function poll(s, request, ms = 2000) {
    s.clock.t += ms;
    const state = s.logins.state(request);
    await flush();
    return state;
  }

  it('канал пикера ещё не открыт — просьба ждёт и уходит с опросом CLI, один раз', async () => {
    const s = starting();
    s.ask();
    await flush();
    expect(await poll(s, 'req-1')).toEqual(pending);
    s.picker.open = true;
    await poll(s, 'req-1');
    await poll(s, 'req-1');
    expect(s.picker.got).toEqual(['req-1']);
    s.logins.result({ request: 'req-1', result: 'signed_in' });
    expect(s.logins.state('req-1')).toEqual(done('signed_in'));
  });

  it('канала нет и через 10 с — error, отмена в канал не идёт', async () => {
    const s = starting();
    s.ask();
    await flush();
    await poll(s, 'req-1', 9999);
    expect(s.logins.state('req-1')).toEqual(pending);
    await flush();
    await poll(s, 'req-1', 1);
    expect(s.logins.state('req-1')).toEqual(done('error'));
    expect(s.sent.filter((m) => m.loginCancel)).toEqual([]);
  });

  it('после предела открывшийся канал просьбу уже не получает', async () => {
    const s = starting();
    s.ask();
    await flush();
    s.picker.open = true;
    expect(await poll(s, 'req-1', 10_000)).toEqual(done('error'));
    expect(s.picker.got).toEqual([]);
  });

  it('отмена во время ожидания канала: пикеру ничего', async () => {
    const s = starting();
    s.ask();
    await flush();
    s.logins.cancel({ id: 's1', cancel: 'req-1' });
    await flush();
    s.picker.open = true;
    expect(await poll(s, 'req-1')).toEqual(done('timeout'));
    expect(s.picker.got).toEqual([]);
  });

  it('замена во время ожидания канала: пикеру только новая и один раз', async () => {
    const s = starting();
    s.ask();
    await flush();
    s.ask({ reason: 'again' });
    await flush();
    s.picker.open = true;
    await poll(s, 'req-2');
    await poll(s, 'req-2');
    expect(s.picker.got).toEqual(['req-2']);
    expect(s.logins.state('req-1')).toEqual(done('error'));
  });

  it('пока отправка в пути, опрос вторую не начинает', async () => {
    let release;
    const { logins, sent, ask } = setup({ answer: () => new Promise((r) => { release = r; }) });
    ask();
    await flush();
    logins.state('req-1');
    logins.services();
    await flush();
    release({ ok: true });
    await flush();
    expect(sent).toHaveLength(1);
  });

  it('ждавшая в очереди просьба получает своё ожидание канала', async () => {
    const s = starting();
    s.ask();
    s.ask({ id: 's2' });
    await flush();
    await poll(s, 'req-2', 10_000);
    expect(s.logins.state('req-1')).toEqual(done('error'));
    await flush();
    expect(await poll(s, 'req-2', 5000)).toEqual(pending);
    s.picker.open = true;
    await poll(s, 'req-2');
    expect(s.picker.got).toEqual(['req-2']);
  });

  it('просроченная по обоим срокам голова закрывается раз и чужую из очереди не уносит', async () => {
    const s = starting();
    s.ask();
    s.ask({ id: 's2' });
    s.clock.t += 20 * MIN;
    // Первая отправка ещё в пути: ожидание канала начнётся с её отказа.
    s.ask({ id: 's3' });
    await flush();
    s.clock.t += 10 * MIN;
    expect(s.logins.state('req-3')).toEqual(pending);
    expect(s.logins.state('req-1')).not.toEqual(pending);
    expect(s.logins.state('req-2')).not.toEqual(pending);
  });

  it('чтение списка сервисов — тоже обращение: ждущая канала уходит', async () => {
    const s = starting();
    s.ask();
    await flush();
    s.picker.open = true;
    s.logins.services();
    await flush();
    expect(s.picker.got).toEqual(['req-1']);
  });

  it('причина в журнал не пишется', async () => {
    const { logins, logged, ask } = setup();
    ask({ reason: 'secret-reason' });
    ask({ id: 's2', reason: 'secret-reason' });
    await flush();
    logins.result({ request: 'req-1', result: 'signed_in' });
    logins.cancel({ id: 's2', cancel: 'req-2' });
    expect(logged.length).toBeGreaterThan(0);
    expect(logged.join('\n')).not.toContain('secret-reason');
  });

  it('список сервисов: только имя и название, мусор отброшен, не массив — отказ', () => {
    const { logins } = setup();
    expect(logins.services()).toEqual([]);
    expect(logins.setServices([
      { name: 'demo-admin', title: 'Demo admin', item: 'uuid', origins: ['https://admin.example.com'] },
      { name: 'demo-mail' }, { title: 'no name' }, null, { name: 'a b' },
    ])).toEqual({});
    expect(logins.services()).toEqual([{ name: 'demo-admin', title: 'Demo admin' }, { name: 'demo-mail', title: '' }]);
    expect(logins.setServices({})).toEqual({ error: 'bad services' });
    expect(logins.services()).toHaveLength(2);
  });
});
